// Pulls the numbers for every sent post and keeps a snapshot each time, so
// the Results page can show how a post grew.
//
// How fresh the numbers are is up to Meta and TikTok, not the app. Meta says
// insights can lag up to 48 hours. To show them as soon as they exist, the app
// checks new posts every hour for their first 3 days, then every 6 hours until
// day 14, then once a day.
import { SECRET } from './secrets.js';
import { Instagram } from './instagram.js';
import { TikTok } from './tiktok.js';
import { freshTikTokToken } from './accounts.js';

const HOUR = 3600 * 1000;

export function dueForCheck(post, lastAt, now = Date.now()) {
  if (!post.sentAt) return false;
  const age = now - new Date(post.sentAt).getTime();
  const every = age < 3 * 24 * HOUR ? HOUR : age < 14 * 24 * HOUR ? 6 * HOUR : 24 * HOUR;
  return !lastAt || now - new Date(lastAt).getTime() >= every - 60 * 1000;
}

export async function refreshMetrics({ store, secrets, force = false, now = Date.now(), deps = {} }) {
  const out = { instagram: 0, tiktok: 0, errors: [] };
  const last = (postId) => store.list('metrics').filter((m) => m.postId === postId).at(-1)?.at;
  const posts = store.list('posts').filter((p) => p.sentAt && (force || dueForCheck(p, last(p.id), now)));

  const igPosts = posts.filter((p) => p.platform === 'instagram' && p.remote?.mediaId);
  if (igPosts.length) {
    try {
      const token = await secrets.get(SECRET.igToken);
      const s = store.settings.instagram;
      const ig = deps.instagram || new Instagram({ token, apiVersion: s.apiVersion, tokenIn: s.tokenIn || 'header' });
      for (const p of igPosts) {
        try {
          const { values, unsupported } = await ig.insights(p.remote.mediaId);
          store.add('metrics', { postId: p.id, platform: 'instagram', at: new Date(now).toISOString(), values, unsupported, source: 'official' });
          out.instagram++;
        } catch (e) { out.errors.push(`Instagram post ${p.id}: ${e.message}`); }
      }
    } catch (e) { out.errors.push('Instagram: ' + e.message); }
  }

  // TikTok: drafts you finished show up in your public video list. A draft
  // is matched to its video once you link it on the Results page (the app
  // suggests the likely match by time).
  const ttPosts = posts.filter((p) => p.platform === 'tiktok' && p.remote?.videoId);
  if (ttPosts.length || force) {
    try {
      const tt = deps.tiktok || new TikTok({ accessToken: await freshTikTokToken({ store, secrets }) });
      const videos = await allTikTokVideos(tt);
      store.setSettings({ tiktok: { lastVideos: videos.slice(0, 40).map((v) => ({ id: v.id, title: v.title || v.video_description || '', create_time: v.create_time, share_url: v.share_url, cover_image_url: v.cover_image_url })) } });
      for (const p of ttPosts) {
        const v = videos.find((x) => x.id === p.remote.videoId);
        if (!v) continue;
        store.add('metrics', { postId: p.id, platform: 'tiktok', at: new Date(now).toISOString(), source: 'official',
          values: { views: v.view_count, likes: v.like_count, comments: v.comment_count, shares: v.share_count } });
        out.tiktok++;
      }
    } catch (e) { out.errors.push('TikTok: ' + e.message); }
  }
  if (out.errors.length) store.log('metrics-errors', { errors: out.errors });
  return out;
}

async function allTikTokVideos(tt, pages = 3) {
  const all = []; let cursor;
  for (let i = 0; i < pages; i++) {
    const d = await tt.listVideos({ max: 20, cursor });
    all.push(...(d.videos || []));
    if (!d.has_more) break;
    cursor = d.cursor;
  }
  return all;
}

// TikTok's official system does not give saves (favorites) or reposts to apps.
// You read them in TikTok Studio and type them in; they are marked "typed in".
export function addManualNumbers(store, postId, values) {
  const clean = {};
  for (const [k, v] of Object.entries(values)) if (v !== '' && v != null && Number.isFinite(Number(v))) clean[k] = Number(v);
  return store.add('metrics', { postId, platform: store.get('posts', postId)?.platform, at: new Date().toISOString(), values: clean, source: 'typed-in' });
}

// Latest value of every number for a post. Official numbers win over typed
// ones for the same number.
export function latestFor(store, postId) {
  const rows = store.list('metrics').filter((m) => m.postId === postId);
  const merged = {}; const from = {};
  for (const src of ['typed-in', 'official']) {
    for (const r of rows.filter((x) => x.source === src)) for (const [k, v] of Object.entries(r.values || {})) if (v != null) { merged[k] = v; from[k] = src; }
  }
  const lastOfficial = rows.filter((r) => r.source === 'official').at(-1)?.at || null;
  return { values: merged, from, checkedAt: lastOfficial };
}

// Simple weekly summary: totals for the last 7 days and the best post.
export function weeklySummary(store, now = Date.now()) {
  const since = now - 7 * 24 * HOUR;
  const posts = store.list('posts').filter((p) => p.sentAt && new Date(p.sentAt).getTime() >= since);
  const rows = posts.map((p) => ({ post: p, ...latestFor(store, p.id) }));
  const total = (k) => rows.reduce((s, r) => s + (Number(r.values[k]) || 0), 0);
  const best = [...rows].sort((a, b) => (b.values.views || 0) - (a.values.views || 0))[0] || null;
  const signups = store.list('waitlist').filter((w) => new Date(w.day).getTime() >= since);
  const bySource = {};
  for (const w of signups) bySource[w.source || 'unknown'] = (bySource[w.source || 'unknown'] || 0) + w.count;
  return {
    posts: posts.length,
    views: total('views'), likes: total('likes'), saves: total('saved') + total('saves'), shares: total('shares'), reposts: total('reposts'), comments: total('comments'),
    best: best && { id: best.post.id, platform: best.post.platform, caption: best.post.caption, views: best.values.views || 0 },
    signups: bySource,
  };
}
