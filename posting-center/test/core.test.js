import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../lib/store.js';
import { checkText, hasBlock, purpleColors, COMMON_APP_LINE } from '../lib/rules.js';
import { probe, platformCheck, fileHash, resize } from '../lib/media.js';
import { approvalFingerprint, sendBlockers } from '../lib/approval.js';
import { chunkPlan, pkce, authUrl } from '../lib/tiktok.js';
import { createHash } from 'node:crypto';

const fx = (n) => new URL('./fixtures/' + n, import.meta.url).pathname;
const rules = (o) => checkText({ today: new Date('2026-11-28'), ...o }).map((i) => i.rule);

test('store starts with posting off and survives reload', () => {
  const d = mkdtempSync(join(tmpdir(), 'pc-'));
  const s = new Store(d);
  assert.equal(s.settings.postingEnabled, false);
  const m = s.add('media', { path: '/x.mp4' });
  assert.equal(new Store(d).get('media', m.id).path, '/x.mp4');
});

test('rules: style and brand', () => {
  assert.ok(rules({ caption: 'Plan your year — week by week' }).includes('no-em-dash'));
  assert.ok(rules({ caption: 'So good \u{1F525}' }).includes('no-emoji'));
  assert.ok(rules({ caption: 'Meet Admit AI' }).includes('no-admit-ai'));
  assert.ok(rules({ caption: 'meet admit-ai' }).includes('no-admit-ai'));
  assert.deepEqual(rules({ caption: 'Two colleges. Up to eight extra essays. Join the waitlist at aplyxa.com.' }), []);
});

test('rules: promises, essays, AI, availability', () => {
  assert.ok(rules({ caption: 'Get into your dream school' }).includes('no-admission-promise'));
  assert.ok(rules({ caption: 'We guarantee results' }).includes('no-admission-promise'));
  assert.ok(rules({ caption: 'It writes your essay for you' }).includes('never-writes-essays'));
  assert.ok(!rules({ caption: 'The AI coach never writes your essay.' }).includes('never-writes-essays'));
  assert.ok(rules({ caption: 'Your coach marks the line to fix.' }).includes('say-it-is-ai'));
  assert.ok(!rules({ caption: 'Your AI coach marks the line to fix.' }).includes('say-it-is-ai'));
  assert.ok(rules({ caption: 'Available now!' }).includes('not-open-yet'));
  assert.ok(!checkText({ caption: 'Available now', today: new Date('2027-08-02') }).some((i) => i.rule === 'not-open-yet'));
  assert.ok(rules({ caption: 'Get the Mac app' }).includes('no-mac-app'));
});

test('rules: labels from tags', () => {
  assert.ok(rules({ caption: 'Stuck? It sees what you see.', tags: ['common-app'] }).includes('common-app-line'));
  assert.ok(!rules({ caption: 'Stuck? ' + COMMON_APP_LINE, tags: ['common-app'] }).includes('common-app-line'));
  assert.ok(rules({ caption: 'Look at this', tags: ['example'] }).includes('label-example'));
});

test('purple check', () => {
  assert.deepEqual(purpleColors(['#070708', '#EDCB84', '#7C3AED', '#ffffff']), ['#7C3AED']);
});

test('media: probe, platform checks, resize', async () => {
  const i = await probe(fx('v916.mp4'));
  assert.equal(i.aspect, '9:16'); assert.equal(i.hasAudio, true); assert.ok(Math.abs(i.duration - 4) < 0.2);
  assert.ok(!hasBlock(platformCheck(i, 'instagram')));
  assert.ok(!hasBlock(platformCheck(i, 'tiktok')));
  const w = await probe(fx('v1610.mp4'));
  assert.ok(hasBlock(platformCheck(w, 'instagram')), 'under 3 seconds is blocked');
  const out = join(mkdtempSync(join(tmpdir(), 'pc-')), 'r.mp4');
  await resize(fx('v1610.mp4'), out, '9:16');
  const r = await probe(out); assert.equal(r.width, 1080); assert.equal(r.height, 1920);
});

test('approval only covers the exact post', async () => {
  const h = await fileHash(fx('v916.mp4'));
  const media = { path: fx('v916.mp4'), tags: [], info: await probe(fx('v916.mp4')) };
  const post = { platform: 'instagram', caption: 'Two colleges. Up to eight extra essays.', hashtags: ['collegeapps'], status: 'approved' };
  post.approval = { fingerprint: approvalFingerprint(post, h) };
  const on = { postingEnabled: true };
  assert.deepEqual(sendBlockers({ post, media, videoHash: h, settings: on }), []);
  assert.ok(sendBlockers({ post, media, videoHash: h, settings: { postingEnabled: false } }).length, 'switch off blocks');
  assert.ok(sendBlockers({ post: { ...post, caption: post.caption + '!' }, media, videoHash: h, settings: on }).some((x) => x.includes('changed')));
  assert.ok(sendBlockers({ post, media, videoHash: 'other', settings: on }).some((x) => x.includes('changed')));
  assert.ok(sendBlockers({ post: { ...post, scheduledFor: '2999-01-01T00:00:00Z' }, media, videoHash: h, settings: on }).length);
  assert.ok(sendBlockers({ post: { ...post, status: 'draft' }, media, videoHash: h, settings: on }).length);
});

test('tiktok chunk plan follows TikTok rules', () => {
  const MB = 1024 * 1024;
  assert.deepEqual(chunkPlan(3 * MB).count, 1);
  assert.deepEqual(chunkPlan(64 * MB).count, 1);
  const p = chunkPlan(105 * MB);
  assert.equal(p.count, 10); assert.equal(p.ranges.at(-1)[1], 105 * MB - 1);
  assert.equal(p.ranges.at(-1)[1] - p.ranges.at(-1)[0] + 1, 15 * MB);
  for (let i = 1; i < p.ranges.length; i++) assert.equal(p.ranges[i][0], p.ranges[i - 1][1] + 1);
});

test('tiktok pkce uses hex sha256 and auth url has the right fields', () => {
  const { verifier, challenge } = pkce();
  assert.ok(verifier.length >= 43 && verifier.length <= 128);
  assert.equal(challenge, createHash('sha256').update(verifier).digest('hex'));
  const u = new URL(authUrl({ clientKey: 'k', redirectUri: 'http://127.0.0.1:47615/tiktok/callback', state: 's', challenge }));
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(u.searchParams.get('scope'), 'user.info.basic,user.info.stats,video.upload,video.list');
});
