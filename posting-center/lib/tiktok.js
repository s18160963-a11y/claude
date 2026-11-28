// TikTok through TikTok's official Login Kit for Desktop and Content Posting API.
// Videos are sent to your TikTok inbox as drafts (scope video.upload). You
// finish each one in the TikTok app. Nothing posts publicly from here.
// Stats come from the video list (scope video.list).
import { createHash, randomBytes } from 'node:crypto';
import { open, stat } from 'node:fs/promises';

const AUTH = 'https://www.tiktok.com/v2/auth/authorize/';
const API = 'https://open.tiktokapis.com';
export const SCOPES = ['user.info.basic', 'user.info.stats', 'video.upload', 'video.list'];

export class TikTokError extends Error {
  constructor(message, detail) { super(message); this.detail = detail; }
}

// TikTok's desktop docs ask for the challenge as the SHA-256 of the verifier
// written in hex (not the base64url most sites use).
export function pkce() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
  const bytes = randomBytes(64);
  const verifier = Array.from(bytes, (b) => chars[b % chars.length]).join('');
  const challenge = createHash('sha256').update(verifier).digest('hex');
  return { verifier, challenge };
}

export function authUrl({ clientKey, redirectUri, state, challenge, scopes = SCOPES }) {
  const u = new URL(AUTH);
  u.searchParams.set('client_key', clientKey);
  u.searchParams.set('scope', scopes.join(','));
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('state', state);
  u.searchParams.set('code_challenge', challenge);
  u.searchParams.set('code_challenge_method', 'S256');
  return u.toString();
}

async function tokenCall(fetchImpl, form) {
  const res = await fetchImpl(`${API}/v2/oauth/token/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Cache-Control': 'no-cache' },
    body: new URLSearchParams(form),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error || !json.access_token) throw new TikTokError(json.error_description || json.error || `TikTok sign-in failed (${res.status})`, json);
  return json; // access_token (24 h), refresh_token (365 days), open_id, scope, expires_in, refresh_expires_in
}

export const exchangeCode = ({ clientKey, clientSecret, code, redirectUri, verifier, fetchImpl = globalThis.fetch }) =>
  tokenCall(fetchImpl, { client_key: clientKey, client_secret: clientSecret, code, grant_type: 'authorization_code', redirect_uri: redirectUri, code_verifier: verifier });

export const refreshToken = ({ clientKey, clientSecret, refreshToken: rt, fetchImpl = globalThis.fetch }) =>
  tokenCall(fetchImpl, { client_key: clientKey, client_secret: clientSecret, grant_type: 'refresh_token', refresh_token: rt });

// TikTok's chunk rules: a file up to 64 MB goes in one piece. Bigger files
// use pieces of the same size, and the last piece also carries the leftover
// bytes. Between 1 and 1000 pieces.
export function chunkPlan(size, preferred = 10 * 1024 * 1024) {
  const MB = 1024 * 1024;
  if (size <= 0) throw new TikTokError('The video file is empty.');
  if (size <= 64 * MB) return { chunkSize: size, count: 1, ranges: [[0, size - 1]] };
  const chunkSize = Math.min(Math.max(preferred, 5 * MB), 64 * MB);
  const count = Math.floor(size / chunkSize);
  if (count > 1000) throw new TikTokError('The video is too big to upload.');
  const ranges = [];
  for (let i = 0; i < count; i++) ranges.push([i * chunkSize, i === count - 1 ? size - 1 : (i + 1) * chunkSize - 1]);
  return { chunkSize, count, ranges };
}

export class TikTok {
  constructor({ accessToken, fetchImpl = globalThis.fetch }) { this.token = accessToken; this.fetch = fetchImpl; }

  async call(path, { method = 'POST', query, body } = {}) {
    const url = new URL(API + path);
    for (const [k, v] of Object.entries(query || {})) url.searchParams.set(k, v);
    const res = await this.fetch(url, {
      method,
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json; charset=UTF-8' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const json = await res.json().catch(() => ({}));
    const code = json.error?.code;
    if (!res.ok || (code && code !== 'ok')) throw new TikTokError(json.error?.message || `TikTok returned ${res.status}`, { status: res.status, code, logId: json.error?.log_id });
    return json.data;
  }

  userInfo() { return this.call('/v2/user/info/', { method: 'GET', query: { fields: 'open_id,display_name,username,follower_count,video_count,likes_count' } }); }

  // Sends one video file to your TikTok inbox as a draft.
  async uploadDraft(file, { fetchImpl = this.fetch } = {}) {
    const { size } = await stat(file);
    const plan = chunkPlan(size);
    const init = await this.call('/v2/post/publish/inbox/video/init/', {
      body: { source_info: { source: 'FILE_UPLOAD', video_size: size, chunk_size: plan.chunkSize, total_chunk_count: plan.count } },
    });
    const fh = await open(file, 'r');
    try {
      for (const [start, end] of plan.ranges) {
        const buf = Buffer.alloc(end - start + 1);
        await fh.read(buf, 0, buf.length, start);
        const res = await fetchImpl(init.upload_url, {
          method: 'PUT',
          headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(buf.length), 'Content-Range': `bytes ${start}-${end}/${size}` },
          body: buf,
        });
        if (![200, 201, 206].includes(res.status)) throw new TikTokError(`TikTok upload stopped at byte ${start} (status ${res.status}).`);
      }
    } finally { await fh.close(); }
    return { publishId: init.publish_id };
  }

  // PROCESSING_UPLOAD, SEND_TO_USER_INBOX (draft is waiting in your inbox),
  // PUBLISH_COMPLETE (you posted it in TikTok), FAILED.
  status(publishId) { return this.call('/v2/post/publish/status/fetch/', { body: { publish_id: publishId } }); }

  // Your public videos with their numbers. TikTok's official system gives
  // views, likes, comments and shares. It does not give saves (favorites) or
  // reposts to apps like this one.
  async listVideos({ max = 20, cursor } = {}) {
    return this.call('/v2/video/list/', {
      query: { fields: 'id,title,video_description,create_time,cover_image_url,share_url,duration,view_count,like_count,comment_count,share_count' },
      body: { max_count: max, ...(cursor ? { cursor } : {}) },
    });
  }
}
