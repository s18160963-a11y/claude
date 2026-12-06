// The app's local server. It only listens on this Mac (127.0.0.1) and every
// request must carry the key the app window was given at start, so websites
// open in Chrome cannot talk to it.
import http from 'node:http';
import { createReadStream, existsSync, statSync, readdirSync, mkdirSync, readFileSync } from 'node:fs';
import { join, extname, basename, resolve, dirname } from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Store } from '../lib/store.js';
import { SECRET } from '../lib/secrets.js';
import { probe, thumbnail, fileHash, FORMATS } from '../lib/media.js';
import { approvalFingerprint, issuesFor, sendBlockers } from '../lib/approval.js';
import { hasBlock } from '../lib/rules.js';
import { sendPost, fullCaption } from '../lib/sender.js';
import { Instagram } from '../lib/instagram.js';
import { pkce, authUrl, exchangeCode, TikTok } from '../lib/tiktok.js';
import { keepInstagramFresh, freshTikTokToken, saveTikTokTokens } from '../lib/accounts.js';
import { refreshMetrics, latestFor, weeklySummary, addManualNumbers } from '../lib/metrics.js';
import { refreshWaitlist } from '../lib/waitlist.js';

const UI = join(dirname(fileURLToPath(import.meta.url)), '..', 'ui');
const VIDEO = new Set(['.mp4', '.mov', '.m4v']);
const AUDIO = new Set(['.mp3', '.wav', '.m4a', '.aac', '.aif', '.aiff']);
const IMAGE = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.m4v': 'video/mp4', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.woff2': 'font/woff2' };

export function createApp({ dataDir, secrets, port = 47615, watchDirs = [], openExternal = null, key = randomBytes(24).toString('hex') }) {
  const store = new Store(dataDir);
  const thumbs = join(dataDir, 'thumbs'); mkdirSync(thumbs, { recursive: true });
  const inbox = join(dataDir, 'inbox'); mkdirSync(inbox, { recursive: true });
  const allWatch = [inbox, ...watchDirs].filter((d) => existsSync(d));
  const pendingTikTok = new Map(); // state -> { verifier, redirectUri, at }
  const redirectUri = `http://127.0.0.1:${port}/tiktok/callback`;
  let busy = new Set();

  // ---------- library ----------
  async function importFile(path, extra = {}) {
    const abs = resolve(path);
    if (!existsSync(abs)) throw new Error('File not found: ' + abs);
    const existing = store.list('media').find((m) => m.path === abs);
    const ext = extname(abs).toLowerCase();
    const kind = VIDEO.has(ext) ? 'video' : AUDIO.has(ext) ? 'sound' : IMAGE.has(ext) ? 'image' : null;
    if (!kind) throw new Error('Not a video, sound or picture: ' + basename(abs));
    const mtime = statSync(abs).mtimeMs;
    if (existing && existing.mtime === mtime) return existing;
    const info = kind === 'image' ? null : await probe(abs).catch(() => null);
    let thumb = null;
    if (kind === 'video' && info) { thumb = join(thumbs, `${Date.now()}-${randomBytes(4).toString('hex')}.jpg`); await thumbnail(abs, thumb, Math.min(1, info.duration / 2)).catch(() => { thumb = null; }); }
    const guess = guessTags(abs, info);
    const row = { path: abs, name: basename(abs), kind, info, thumb, mtime, hash: await fileHash(abs), ...extra };
    if (existing) return store.update('media', existing.id, row);
    return store.add('media', { tags: guess, notes: '', onScreenText: '', ...row });
  }

  function guessTags(path, info) {
    const n = basename(path).toLowerCase(); const t = new Set();
    if (info?.aspect === '9:16') t.add('9:16'); if (info?.aspect === '4:5') t.add('4:5'); if (info?.aspect === '16:10') t.add('16:10');
    if (/voice|commonapp|common-app|glow/.test(n)) t.add('common-app');
    if (/essay|feedback|lesson|plan|voice|glow/.test(n)) t.add('example');
    if (/higgsfield/.test(n)) t.add('ai-generated');
    for (const s of ['essay-plan', 'lesson-check', 'voice-glow', 'supplements', 'essay-feedback']) if (n.includes(s)) t.add(s);
    return [...t];
  }

  async function scanWatch() {
    for (const d of allWatch) {
      for (const f of readdirSync(d)) {
        if (f.startsWith('.')) continue;
        const p = join(d, f); const ext = extname(f).toLowerCase();
        if (!(VIDEO.has(ext) || AUDIO.has(ext) || IMAGE.has(ext))) continue;
        try { if (statSync(p).isFile()) await importFile(p); } catch (e) { store.log('import-error', { file: p, error: e.message }); }
      }
    }
  }

  // ---------- posts ----------
  function postView(p) {
    const media = store.get('media', p.mediaId);
    const issues = issuesFor(p, media);
    const approvedStillValid = !!(p.approval && media && p.approval.fingerprint === approvalFingerprint(p, media.hash));
    return { ...p, fullCaption: fullCaption(p), issues, canApprove: !hasBlock(issues) && !!media, approvedStillValid, numbers: latestFor(store, p.id) };
  }

  const EDITABLE = ['caption', 'hashtags', 'scheduledFor', 'coverAt', 'coverMediaId', 'mediaId', 'notes', 'platform'];
  function editPost(id, patch) {
    const p = store.get('posts', id);
    if (!p) throw httpErr(404, 'Post not found');
    if (['sending', 'posted', 'in-tiktok-drafts', 'check-instagram'].includes(p.status)) throw httpErr(409, 'This post was already sent and can no longer be edited.');
    const clean = {};
    for (const k of EDITABLE) if (k in patch) clean[k] = patch[k];
    if ('hashtags' in clean) clean.hashtags = normTags(clean.hashtags);
    const changed = Object.keys(clean).some((k) => JSON.stringify(p[k]) !== JSON.stringify(clean[k]));
    // Any change to an approved post takes the approval away.
    if (changed && (p.status === 'approved' || p.approval)) { clean.status = 'draft'; clean.approval = null; store.log('approval-cleared', { postId: id, reason: 'edited' }); }
    return store.update('posts', id, clean);
  }

  async function approve(id, { fingerprint }) {
    const p = store.get('posts', id); const media = p && store.get('media', p.mediaId);
    if (!p || !media) throw httpErr(404, 'Post not found');
    if (p.status !== 'draft' && p.status !== 'failed') throw httpErr(409, `Cannot approve a post that is "${p.status}".`);
    const fresh = await importFile(media.path); // re-read the file so the fingerprint is of what is on disk now
    const fp = approvalFingerprint(p, fresh.hash);
    // The window sends the fingerprint of what you were looking at. If the
    // post changed in between, the click does not count.
    if (fingerprint !== fp) throw httpErr(409, 'The post changed while you were looking at it. Check it again, then approve.');
    if (hasBlock(issuesFor(p, fresh))) throw httpErr(409, 'Fix the red items first.');
    store.log('approved', { postId: id, fingerprint: fp, scheduledFor: p.scheduledFor || null });
    return store.update('posts', id, { status: 'approved', approval: { at: new Date().toISOString(), fingerprint: fp }, error: null });
  }

  async function send(id) {
    if (busy.has(id)) return { ok: false, blockers: ['Already sending.'] };
    busy.add(id);
    try { return await sendPost({ store, secrets, postId: id }); } finally { busy.delete(id); }
  }

  // ---------- background jobs ----------
  async function tick() {
    const now = new Date();
    if (store.settings.postingEnabled) {
      for (const p of store.list('posts')) {
        if (p.status === 'approved' && p.scheduledFor && new Date(p.scheduledFor) <= now) await send(p.id);
      }
    }
    // Drafts you finished in TikTok
    for (const p of store.list('posts').filter((x) => x.status === 'in-tiktok-drafts' && x.remote?.publishId)) {
      const last = p.remote.checkedAt ? new Date(p.remote.checkedAt).getTime() : 0;
      if (Date.now() - last < 15 * 60 * 1000) continue;
      try {
        const tt = new TikTok({ accessToken: await freshTikTokToken({ store, secrets }) });
        const s = await tt.status(p.remote.publishId);
        const patch = { remote: { ...p.remote, lastStatus: s.status, checkedAt: new Date().toISOString() } };
        if (s.status === 'PUBLISH_COMPLETE') patch.status = 'posted-on-tiktok';
        if (s.status === 'FAILED') { patch.status = 'failed'; patch.error = s.fail_reason || 'TikTok said the upload failed.'; }
        store.update('posts', p.id, patch);
      } catch (e) { store.update('posts', p.id, { remote: { ...p.remote, checkedAt: new Date().toISOString(), lastError: e.message } }); }
    }
  }
  async function slowTick() {
    await scanWatch().catch(() => {});
    await refreshMetrics({ store, secrets }).catch((e) => store.log('metrics-error', { error: e.message }));
    await keepInstagramFresh({ store, secrets }).catch((e) => store.log('instagram-refresh-error', { error: e.message }));
    await refreshWaitlist({ store, secrets }).catch((e) => store.log('waitlist-error', { error: e.message }));
  }

  // ---------- connections ----------
  async function connectionState() {
    const ig = await secrets.get(SECRET.igToken), tt = await secrets.get(SECRET.ttRefresh), blob = await secrets.get(SECRET.blobToken);
    const s = store.settings;
    return {
      instagram: ig ? { connected: true, username: s.instagram.username, userId: s.instagram.userId, accountType: s.instagram.accountType, tokenExpiresAt: s.instagram.tokenExpiresAt } : { connected: false },
      tiktok: tt ? { connected: true, username: s.tiktok.username, scope: s.tiktok.scope, refreshExpiresAt: s.tiktok.refreshExpiresAt } : { connected: false, clientKey: s.tiktok.clientKey || null },
      blob: { connected: !!blob },
      waitlist: { connected: !!(await secrets.get(SECRET.waitlistToken)), total: s.waitlist?.total ?? null, checkedAt: s.waitlist?.checkedAt || null },
      redirectUri,
    };
  }

  // ---------- http ----------
  const routes = [];
  const on = (method, pattern, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn });

  on('GET', '/api/state', async () => ({ settings: publicSettings(store.settings), connections: await connectionState(), formats: FORMATS, watch: allWatch, inbox }));
  on('GET', '/api/media', () => store.list('media'));
  on('POST', '/api/media/import', async (b) => importFile(b.path, b.tags ? { tags: b.tags } : {}));
  on('POST', '/api/media/scan', async () => { await scanWatch(); return store.list('media'); });
  on('PATCH', '/api/media/:id', (b, p) => {
    const clean = {};
    for (const k of ['tags', 'notes', 'onScreenText', 'name']) if (k in b) clean[k] = k === 'tags' ? [...new Set((b.tags || []).map((t) => String(t).trim().toLowerCase()).filter(Boolean))] : String(b[k]);
    // Tags and on-screen text feed the rule checks, so approvals using this media are cleared.
    for (const post of store.list('posts').filter((x) => x.mediaId === p.id && x.status === 'approved')) store.update('posts', post.id, { status: 'draft', approval: null });
    return store.update('media', p.id, clean);
  });
  on('DELETE', '/api/media/:id', (b, p) => {
    if (store.list('posts').some((x) => x.mediaId === p.id && x.status !== 'draft')) throw httpErr(409, 'A post that is approved or sent uses this. It stays in the library.');
    store.remove('media', p.id); return { ok: true };
  });

  on('GET', '/api/posts', () => store.list('posts').map(postView));
  on('POST', '/api/posts', (b) => {
    if (!store.get('media', b.mediaId)) throw httpErr(400, 'Pick a video first.');
    if (!['instagram', 'tiktok'].includes(b.platform)) throw httpErr(400, 'Pick Instagram or TikTok.');
    return postView(store.add('posts', { mediaId: b.mediaId, platform: b.platform, caption: b.caption || '', hashtags: normTags(b.hashtags || []), scheduledFor: b.scheduledFor || null, coverAt: b.coverAt ?? null, status: 'draft', approval: null }));
  });
  on('PATCH', '/api/posts/:id', (b, p) => postView(editPost(p.id, b)));
  on('DELETE', '/api/posts/:id', (b, p) => {
    const post = store.get('posts', p.id);
    if (post && !['draft', 'approved', 'failed'].includes(post.status)) throw httpErr(409, 'Sent posts stay in the record.');
    store.remove('posts', p.id); return { ok: true };
  });
  on('POST', '/api/posts/:id/approve', async (b, p) => postView(await approve(p.id, b)));
  on('POST', '/api/posts/:id/unapprove', (b, p) => {
    const post = store.get('posts', p.id);
    if (post?.status !== 'approved') throw httpErr(409, 'Not approved.');
    store.log('unapproved', { postId: p.id });
    return postView(store.update('posts', p.id, { status: 'draft', approval: null }));
  });
  on('GET', '/api/posts/:id/blockers', async (b, p) => {
    const post = store.get('posts', p.id); const media = store.get('media', post.mediaId);
    return { blockers: sendBlockers({ post, media, videoHash: media ? await fileHash(media.path) : null, settings: store.settings }) };
  });
  on('POST', '/api/posts/:id/send', async (b, p) => send(p.id));
  on('POST', '/api/posts/:id/numbers', (b, p) => addManualNumbers(store, p.id, b));
  on('POST', '/api/posts/:id/link-tiktok', (b, p) => {
    const post = store.get('posts', p.id);
    if (post.platform !== 'tiktok') throw httpErr(400, 'Not a TikTok post.');
    return postView(store.update('posts', p.id, { remote: { ...post.remote, videoId: String(b.videoId), shareUrl: b.shareUrl || null }, status: 'posted-on-tiktok', sentAt: post.sentAt || new Date().toISOString() }));
  });

  on('GET', '/api/waitlist', async () => ({
    connected: !!(await secrets.get(SECRET.waitlistToken)),
    total: store.settings.waitlist?.total ?? null,
    checkedAt: store.settings.waitlist?.checkedAt || null,
    days: store.list('waitlist'),
  }));
  on('POST', '/api/waitlist/refresh', async () => refreshWaitlist({ store, secrets }));
  on('GET', '/api/results', () => ({ posts: store.list('posts').filter((p) => p.sentAt).map(postView), week: weeklySummary(store), tiktokVideos: store.settings.tiktok.lastVideos || [] }));
  on('POST', '/api/metrics/refresh', async () => refreshMetrics({ store, secrets, force: true }));
  on('GET', '/api/log', () => store.list('log').slice(-200).reverse());

  on('POST', '/api/settings/posting', (b) => {
    // Turning posting on needs the exact words, so a stray click cannot do it.
    if (b.enabled === true && b.confirm !== 'TURN POSTING ON') throw httpErr(400, 'Type TURN POSTING ON to switch posting on.');
    store.setSettings({ postingEnabled: b.enabled === true });
    store.log(b.enabled ? 'posting-on' : 'posting-off');
    return publicSettings(store.settings);
  });

  on('POST', '/api/connect/instagram', async (b) => {
    const token = String(b.token || '').trim();
    if (!/^[A-Za-z0-9_\-|.]{20,}$/.test(token)) throw httpErr(400, 'That does not look like an Instagram access token.');
    const ig = new Instagram({ token, apiVersion: store.settings.instagram.apiVersion });
    let me;
    try { me = await ig.me(); }
    catch (e) {
      // Some setups want the token in the link instead of a header.
      me = await new Instagram({ token, apiVersion: store.settings.instagram.apiVersion, tokenIn: 'query' }).me();
      store.setSettings({ instagram: { tokenIn: 'query' } });
    }
    if (!me.user_id && !me.id) throw httpErr(400, 'Instagram did not accept the token.');
    if (me.account_type && !['BUSINESS', 'MEDIA_CREATOR', 'CREATOR'].includes(me.account_type)) throw httpErr(400, `This account is ${me.account_type}. Switch it to a Professional account first.`);
    await secrets.set(SECRET.igToken, token);
    // The real expiry is learned at the first refresh. Until then assume the
    // token is already partly used, so it refreshes early rather than late.
    store.setSettings({ instagram: { userId: me.user_id || me.id, username: me.username, accountType: me.account_type, tokenExpiresAt: new Date(Date.now() + 40 * 86400e3).toISOString() } });
    store.log('instagram-connected', { username: me.username });
    return connectionState();
  });
  on('POST', '/api/connect/blob', async (b) => {
    const token = String(b.token || '').trim();
    if (!token.startsWith('vercel_blob_rw_')) throw httpErr(400, 'That does not look like a Vercel Blob read-write token (it starts with vercel_blob_rw_).');
    await secrets.set(SECRET.blobToken, token); store.log('blob-connected'); return connectionState();
  });
  on('POST', '/api/connect/waitlist', async (b) => {
    const token = String(b.token || '').trim();
    if (!/^[a-f0-9]{64}$/i.test(token)) throw httpErr(400, 'That does not look like the 64-character waitlist key.');
    // Try the new key first. If aplyxa.com refuses it, put back whatever key was saved before.
    const previous = await secrets.get(SECRET.waitlistToken);
    await secrets.set(SECRET.waitlistToken, token);
    try { await refreshWaitlist({ store, secrets }); }
    catch (e) {
      if (previous) await secrets.set(SECRET.waitlistToken, previous); else await secrets.delete(SECRET.waitlistToken);
      throw httpErr(400, 'aplyxa.com did not accept the key: ' + e.message);
    }
    store.log('waitlist-connected'); return connectionState();
  });
  on('POST', '/api/connect/tiktok/start', async (b) => {
    const clientKey = String(b.clientKey || store.settings.tiktok.clientKey || '').trim();
    if (!clientKey) throw httpErr(400, 'Enter the TikTok client key.');
    if (b.clientSecret) await secrets.set(SECRET.ttClientSecret, String(b.clientSecret).trim());
    if (!(await secrets.get(SECRET.ttClientSecret))) throw httpErr(400, 'Enter the TikTok client secret.');
    store.setSettings({ tiktok: { clientKey } });
    const { verifier, challenge } = pkce(); const state = randomBytes(16).toString('hex');
    pendingTikTok.set(state, { verifier, at: Date.now() });
    const url = authUrl({ clientKey, redirectUri, state, challenge });
    if (openExternal) await openExternal(url);
    return { url };
  });
  on('POST', '/api/disconnect/:which', async (b, p) => {
    if (p.which === 'instagram') { await secrets.delete(SECRET.igToken); store.setSettings({ instagram: { userId: null, username: null, tokenExpiresAt: null } }); }
    else if (p.which === 'tiktok') { await secrets.delete(SECRET.ttAccess); await secrets.delete(SECRET.ttRefresh); store.setSettings({ tiktok: { openId: null, username: null } }); }
    else if (p.which === 'blob') await secrets.delete(SECRET.blobToken);
    else if (p.which === 'waitlist') await secrets.delete(SECRET.waitlistToken);
    else throw httpErr(400, 'Unknown');
    store.log('disconnected', { which: p.which });
    return connectionState();
  });

  async function tiktokCallback(url, res) {
    const state = url.searchParams.get('state'); const code = url.searchParams.get('code');
    const pend = state && pendingTikTok.get(state);
    pendingTikTok.delete(state);
    const page = (msg) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><meta charset=utf-8><body style="background:#070708;color:#F2F2F0;font:18px system-ui;padding:48px"><h2 style="color:#EDCB84">Aplyxa Posting Center</h2><p>${msg}</p><p>You can close this tab.</p>`); };
    if (!pend || Date.now() - pend.at > 10 * 60 * 1000) return page('This sign-in link expired or did not come from the app. Start again from Settings.');
    if (!code) return page('TikTok did not sign you in: ' + escapeHtml(url.searchParams.get('error_description') || url.searchParams.get('error') || 'no code'));
    try {
      const t = await exchangeCode({ clientKey: store.settings.tiktok.clientKey, clientSecret: await secrets.get(SECRET.ttClientSecret), code, redirectUri, verifier: pend.verifier });
      await saveTikTokTokens({ store, secrets, t });
      try { const u = await new TikTok({ accessToken: t.access_token }).userInfo(); store.setSettings({ tiktok: { username: u.user?.username || u.user?.display_name } }); } catch {}
      store.log('tiktok-connected', { scope: t.scope });
      page('TikTok is connected.');
    } catch (e) { page('TikTok sign-in failed: ' + escapeHtml(e.message)); }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://127.0.0.1:${port}`);
      // Block anything that is not addressed to this app on this Mac.
      if (req.headers.host !== `127.0.0.1:${port}` && req.headers.host !== `localhost:${port}`) { res.writeHead(403); return res.end(); }
      if (url.pathname === '/tiktok/callback') return tiktokCallback(url, res);
      if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/file/')) {
        const given = req.headers['x-pc-key'] || url.searchParams.get('k') || '';
        if (!safeEq(given, key)) { res.writeHead(401); return res.end('{}'); }
      }
      if (url.pathname.startsWith('/file/')) return serveFile(req, res, url);
      if (url.pathname.startsWith('/api/')) {
        for (const r of routes) {
          if (r.method !== req.method) continue;
          const m = r.re.exec(url.pathname);
          if (!m) continue;
          const body = req.method === 'GET' ? {} : await readJson(req);
          const out = await r.fn(body, m.groups || {}, url);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify(out));
        }
        res.writeHead(404); return res.end('{"error":"not found"}');
      }
      // The window itself
      const f = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      const p = resolve(UI, f);
      if (!p.startsWith(UI) || !existsSync(p)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': MIME[extname(p)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      createReadStream(p).pipe(res);
    } catch (e) {
      res.writeHead(e.status || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
  });

  function serveFile(req, res, url) {
    const [, , kind, id] = url.pathname.split('/');
    const m = store.get('media', id);
    const p = kind === 'thumb' ? m?.thumb : m?.path;
    if (!p || !existsSync(p)) { res.writeHead(404); return res.end(); }
    const size = statSync(p).size; const type = MIME[extname(p).toLowerCase()] || 'application/octet-stream';
    const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    if (range) {
      const start = range[1] ? Number(range[1]) : 0; const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 });
      return createReadStream(p, { start, end }).pipe(res);
    }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes' });
    createReadStream(p).pipe(res);
  }

  let timers = [];
  return {
    store, key, port, importFile, scanWatch, tick, slowTick,
    // Rejects (instead of crashing the app) if another program already uses the port.
    listen: () => new Promise((r, reject) => server.once('error', reject).listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      timers = [setInterval(() => tick().catch(() => {}), 60 * 1000), setInterval(() => slowTick().catch(() => {}), 10 * 60 * 1000)];
      scanWatch().catch(() => {}).then(() => slowTick().catch(() => {}));
      r();
    })),
    close: () => { timers.forEach(clearInterval); return new Promise((r) => server.close(r)); },
  };
}

function publicSettings(s) {
  const { tiktok, ...rest } = s;
  const { lastVideos, ...tt } = tiktok || {};
  return { ...rest, tiktok: tt };
}
function normTags(t) { return [...new Set((Array.isArray(t) ? t : String(t).split(/[\s,]+/)).map((x) => String(x).trim().replace(/^#+/, '')).filter(Boolean))]; }
function httpErr(status, message) { const e = new Error(message); e.status = status; return e; }
function safeEq(a, b) { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); }
function escapeHtml(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]); }
function readJson(req) {
  return new Promise((resolve, reject) => {
    let s = ''; req.on('data', (d) => { s += d; if (s.length > 1e6) reject(httpErr(413, 'Too big')); });
    req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch { reject(httpErr(400, 'Bad JSON')); } });
  });
}
