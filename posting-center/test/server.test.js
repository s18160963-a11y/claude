import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';
import { MemorySecrets } from '../lib/secrets.js';
import { buildArgs } from '../tools/mix.mjs';

const fx = (n) => new URL('./fixtures/' + n, import.meta.url).pathname;

test('local server: key, approval flow, posting switch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-'));
  const port = 18000 + Math.floor(Math.random() * 1000);
  const app = createApp({ dataDir: dir, secrets: new MemorySecrets(), port, key: 'k' });
  await app.listen();
  const call = async (method, path, body, key = 'k') => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'X-PC-Key': key, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  try {
    assert.equal((await call('GET', '/api/state', null, 'wrong')).status, 401);
    const vid = join(dir, 'inbox', 'clip.mp4'); copyFileSync(fx('v916.mp4'), vid);
    await call('POST', '/api/media/scan');
    const media = (await call('GET', '/api/media')).body;
    assert.equal(media.length, 1);
    const post = (await call('POST', '/api/posts', { mediaId: media[0].id, platform: 'instagram', caption: 'Two colleges. Up to eight extra essays.', hashtags: '#collegeapps' })).body;
    assert.deepEqual(post.hashtags, ['collegeapps']);
    // Wrong fingerprint is refused
    assert.equal((await call('POST', `/api/posts/${post.id}/approve`, { fingerprint: 'nope' })).status, 409);
    const { approvalFingerprint } = await import('../lib/approval.js');
    const fp = approvalFingerprint(post, media[0].hash);
    const ok = await call('POST', `/api/posts/${post.id}/approve`, { fingerprint: fp });
    assert.equal(ok.body.status, 'approved');
    // Sending is refused while posting is off
    const send = await call('POST', `/api/posts/${post.id}/send`);
    assert.equal(send.body.ok, false);
    assert.ok(send.body.blockers.some((b) => b.includes('switched off')));
    // Editing clears approval
    const ed = await call('PATCH', `/api/posts/${post.id}`, { caption: 'New words.' });
    assert.equal(ed.body.status, 'draft'); assert.equal(ed.body.approval, null);
    // Posting switch needs the exact words
    assert.equal((await call('POST', '/api/settings/posting', { enabled: true, confirm: 'yes' })).status, 400);
    assert.equal((await call('POST', '/api/settings/posting', { enabled: true, confirm: 'TURN POSTING ON' })).body.postingEnabled, true);
    assert.equal((await call('POST', '/api/settings/posting', { enabled: false })).body.postingEnabled, false);
    // A rule-breaking post cannot be approved
    const bad = (await call('POST', '/api/posts', { mediaId: media[0].id, platform: 'tiktok', caption: 'Get into your dream school' })).body;
    assert.equal(bad.canApprove, false);
    assert.equal((await call('POST', `/api/posts/${bad.id}/approve`, { fingerprint: approvalFingerprint(bad, media[0].hash) })).status, 409);
  } finally { await app.close(); }
});

test('mixer builds a valid ffmpeg command', () => {
  const a = buildArgs({ video: 'v.mp4', out: 'o.mp4', format: '9:16', trim: { start: 0, end: 5 }, layers: [{ file: 'm.mp3', at: 0.5, volume: 0.4, duckUnder: 'voice' }, { file: 'vo.m4a', at: 1, name: 'voice' }], text: [{ say: "It's 3:00", from: 0, to: 2 }] });
  const fc = a[a.indexOf('-filter_complex') + 1];
  assert.match(fc, /sidechaincompress/);
  assert.match(fc, /amix=inputs=2/);
  assert.match(fc, /loudnorm=I=-14/);
  assert.match(fc, /It’s 3\\:00/);
  assert.equal(a.at(-1), 'o.mp4');
});
