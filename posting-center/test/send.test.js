// Sending, tested against fake Instagram and TikTok servers. No real account
// is ever touched by tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../lib/store.js';
import { MemorySecrets, SECRET } from '../lib/secrets.js';
import { probe, fileHash } from '../lib/media.js';
import { approvalFingerprint } from '../lib/approval.js';
import { sendPost } from '../lib/sender.js';
import { Instagram } from '../lib/instagram.js';
import { TikTok } from '../lib/tiktok.js';
import { refreshMetrics, latestFor, addManualNumbers } from '../lib/metrics.js';

const fx = (n) => new URL('./fixtures/' + n, import.meta.url).pathname;
const json = (status, body) => ({ ok: status < 400, status, json: async () => body });

async function setup({ enabled = true } = {}) {
  const store = new Store(mkdtempSync(join(tmpdir(), 'pc-')));
  const secrets = new MemorySecrets();
  await secrets.set(SECRET.igToken, 'IGTOKEN');
  await secrets.set(SECRET.blobToken, 'BLOB');
  store.setSettings({ postingEnabled: enabled, instagram: { userId: '17841400000000000' } });
  const media = store.add('media', { path: fx('v916.mp4'), tags: [], info: await probe(fx('v916.mp4')) });
  const post = store.add('posts', { mediaId: media.id, platform: 'instagram', caption: 'Two colleges. Up to eight extra essays.', hashtags: ['collegeapps'], status: 'draft' });
  const approve = async (p = post) => store.update('posts', p.id, { status: 'approved', approval: { at: new Date().toISOString(), fingerprint: approvalFingerprint(store.get('posts', p.id), await fileHash(fx('v916.mp4'))) } });
  return { store, secrets, media, post, approve };
}

function fakeInstagram(calls, { publishFails } = {}) {
  return new Instagram({ token: 'IGTOKEN', fetchImpl: async (url, opts = {}) => {
    const u = new URL(url); calls.push({ method: opts.method || 'GET', path: u.pathname, body: opts.body?.toString(), auth: opts.headers?.Authorization });
    if (u.pathname.endsWith('/media') && opts.method === 'POST') return json(200, { id: 'CONTAINER1' });
    if (u.pathname.endsWith('/CONTAINER1')) return json(200, { status_code: 'FINISHED' });
    if (u.pathname.endsWith('/media_publish')) { if (publishFails === 'network') throw new TypeError('fetch failed'); if (publishFails) return json(400, { error: { message: 'bad', code: 9004 } }); return json(200, { id: 'MEDIA1' }); }
    if (u.pathname.endsWith('/MEDIA1')) return json(200, { id: 'MEDIA1', permalink: 'https://www.instagram.com/reel/abc/' });
    if (u.pathname.endsWith('/MEDIA1/insights')) {
      const m = u.searchParams.get('metric');
      if (m.includes(',')) return json(400, { error: { message: 'reposts not supported', code: 100 } });
      if (m === 'reposts') return json(400, { error: { message: 'unsupported', code: 100 } });
      return json(200, { data: [{ name: m, values: [{ value: 7 }] }] });
    }
    return json(404, { error: { message: 'unexpected ' + u.pathname } });
  } });
}
const fakeLink = async (file, token, fn) => fn('https://example.public.blob.vercel-storage.com/tmp.mp4');

test('nothing is sent while posting is switched off, even if approved', async () => {
  const { store, secrets, post, approve } = await setup({ enabled: false });
  await approve();
  const calls = [];
  const r = await sendPost({ store, secrets, postId: post.id, deps: { instagram: fakeInstagram(calls), withTempLink: fakeLink } });
  assert.equal(r.ok, false); assert.equal(calls.length, 0);
  assert.equal(store.get('posts', post.id).status, 'approved');
});

test('an unapproved post is never sent', async () => {
  const { store, secrets, post } = await setup();
  const calls = [];
  const r = await sendPost({ store, secrets, postId: post.id, deps: { instagram: fakeInstagram(calls), withTempLink: fakeLink } });
  assert.equal(r.ok, false); assert.equal(calls.length, 0);
});

test('editing after approval cancels the approval', async () => {
  const { store, secrets, post, approve } = await setup();
  await approve();
  store.update('posts', post.id, { caption: 'Changed caption.' });
  const calls = [];
  const r = await sendPost({ store, secrets, postId: post.id, deps: { instagram: fakeInstagram(calls), withTempLink: fakeLink } });
  assert.equal(r.ok, false); assert.equal(calls.length, 0);
});

test('approved Instagram post goes through container, wait, publish', async () => {
  const { store, secrets, post, approve } = await setup();
  await approve();
  const calls = [];
  const r = await sendPost({ store, secrets, postId: post.id, deps: { instagram: fakeInstagram(calls), withTempLink: fakeLink, waitOpts: { sleep: async () => {} } } });
  assert.equal(r.ok, true, JSON.stringify(r));
  const p = store.get('posts', post.id);
  assert.equal(p.status, 'posted'); assert.equal(p.remote.mediaId, 'MEDIA1');
  assert.equal(p.remote.permalink, 'https://www.instagram.com/reel/abc/');
  const create = calls.find((c) => c.path.endsWith('/media') && c.method === 'POST');
  const body = new URLSearchParams(create.body);
  assert.equal(body.get('media_type'), 'REELS');
  assert.equal(body.get('caption'), 'Two colleges. Up to eight extra essays.\n\n#collegeapps');
  assert.equal(calls.filter((c) => c.path.endsWith('/media_publish')).length, 1);
  assert.ok(calls.every((c) => c.auth === 'Bearer IGTOKEN'));
  // A second send is refused: it is no longer "approved".
  const again = await sendPost({ store, secrets, postId: post.id, deps: { instagram: fakeInstagram(calls), withTempLink: fakeLink } });
  assert.equal(again.ok, false);
  assert.equal(calls.filter((c) => c.path.endsWith('/media_publish')).length, 1);
});

test('unclear publish result is marked "check Instagram" and never retried', async () => {
  const { store, secrets, post, approve } = await setup();
  await approve();
  const r = await sendPost({ store, secrets, postId: post.id, deps: { instagram: fakeInstagram([], { publishFails: 'network' }), withTempLink: fakeLink, waitOpts: { sleep: async () => {} } } });
  assert.equal(r.status, 'check-instagram');
  const r2 = await sendPost({ store, secrets, postId: post.id, deps: { instagram: fakeInstagram([], {}), withTempLink: fakeLink } });
  assert.equal(r2.ok, false);
});

test('a clear Instagram error is "failed"', async () => {
  const { store, secrets, post, approve } = await setup();
  await approve();
  const r = await sendPost({ store, secrets, postId: post.id, deps: { instagram: fakeInstagram([], { publishFails: 'api' }), withTempLink: fakeLink, waitOpts: { sleep: async () => {} } } });
  assert.equal(r.status, 'failed');
});

test('TikTok post goes to drafts with correct upload headers', async () => {
  const { store, secrets, media, approve } = await setup();
  const post = store.add('posts', { mediaId: media.id, platform: 'tiktok', caption: 'Two colleges. Up to eight extra essays.', hashtags: [], status: 'draft' });
  await approve(post);
  const calls = [];
  const tt = new TikTok({ accessToken: 'TT', fetchImpl: async (url, opts = {}) => {
    const u = new URL(url); calls.push({ url: u.toString(), opts });
    if (u.pathname === '/v2/post/publish/inbox/video/init/') return json(200, { data: { publish_id: 'v_inbox_1', upload_url: 'https://open-upload.tiktokapis.com/upload/?upload_id=1&upload_token=x' }, error: { code: 'ok' } });
    if (u.host === 'open-upload.tiktokapis.com') return { status: 201, ok: true, json: async () => ({}) };
    if (u.pathname === '/v2/post/publish/status/fetch/') return json(200, { data: { status: 'SEND_TO_USER_INBOX' }, error: { code: 'ok' } });
    return json(404, {});
  } });
  const r = await sendPost({ store, secrets, postId: post.id, deps: { tiktok: tt, tiktokToken: 'TT' } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(store.get('posts', post.id).status, 'in-tiktok-drafts');
  const init = JSON.parse(calls[0].opts.body);
  assert.equal(init.source_info.source, 'FILE_UPLOAD');
  assert.equal(init.source_info.total_chunk_count, 1);
  const put = calls.find((c) => c.opts.method === 'PUT');
  assert.equal(put.url, 'https://open-upload.tiktokapis.com/upload/?upload_id=1&upload_token=x');
  assert.equal(put.opts.headers['Content-Range'], `bytes 0-${init.source_info.video_size - 1}/${init.source_info.video_size}`);
});

test('metrics: Instagram skips unsupported metrics, typed-in numbers merge', async () => {
  const { store, secrets, post } = await setup();
  store.update('posts', post.id, { status: 'posted', sentAt: new Date().toISOString(), remote: { mediaId: 'MEDIA1' } });
  const r = await refreshMetrics({ store, secrets, force: true, deps: { instagram: fakeInstagram([]) } });
  assert.equal(r.instagram, 1);
  const row = store.list('metrics')[0];
  assert.ok(row.unsupported.includes('reposts'));
  assert.equal(row.values.views, 7);
  addManualNumbers(store, post.id, { reposts: '3', views: '999' });
  const l = latestFor(store, post.id);
  assert.equal(l.values.reposts, 3); assert.equal(l.from.reposts, 'typed-in');
  assert.equal(l.values.views, 7, 'official number wins');
});

test('waitlist: reads daily counts per source', async () => {
  const { refreshWaitlist } = await import('../lib/waitlist.js');
  const { store, secrets } = await setup();
  await secrets.set(SECRET.waitlistToken, 'a'.repeat(64));
  let auth;
  const r = await refreshWaitlist({ store, secrets, now: new Date('2026-11-28T12:00:00Z'), fetchImpl: async (url, o) => { auth = o.headers.Authorization; assert.equal(new URL(url).searchParams.get('since'), '2026-09-29'); return json(200, { days: [{ day: '2026-11-27', source: 'tiktok', count: 3 }, { day: '2026-11-28', source: 'instagram', count: 2 }], total: 41 }); } });
  assert.equal(auth, 'Bearer ' + 'a'.repeat(64));
  assert.equal(r.days, 2);
  const { weeklySummary } = await import('../lib/metrics.js');
  assert.deepEqual(weeklySummary(store, new Date('2026-11-28T12:00:00Z').getTime()).signups, { tiktok: 3, instagram: 2 });
});
