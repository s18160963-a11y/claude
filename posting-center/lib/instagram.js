// Instagram through Meta's official "Instagram API with Instagram Login".
// Host: graph.instagram.com. Permissions: instagram_business_basic,
// instagram_business_content_publish, instagram_business_manage_insights.
// Reels are published from a public video link: the app puts the file at a
// temporary, unguessable Vercel Blob link, Instagram fetches it, and the app
// deletes it right after.

const HOST = 'https://graph.instagram.com';

export class InstagramError extends Error {
  constructor(message, detail) { super(message); this.detail = detail; }
}

export class Instagram {
  // tokenIn: 'header' keeps the token out of links. If Meta ever rejects the
  // header, 'query' sends it the way Meta's examples show.
  constructor({ token, apiVersion = 'v25.0', tokenIn = 'header', fetchImpl = globalThis.fetch }) {
    this.token = token; this.v = apiVersion; this.tokenIn = tokenIn; this.fetch = fetchImpl;
  }

  async call(method, path, params = {}) {
    const url = new URL(`${HOST}/${this.v}/${path.replace(/^\//, '')}`);
    const body = new URLSearchParams();
    const target = method === 'GET' ? url.searchParams : body;
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) target.set(k, String(v));
    const headers = {};
    if (this.tokenIn === 'query') target.set('access_token', this.token); else headers.Authorization = `Bearer ${this.token}`;
    const res = await this.fetch(url, { method, headers, ...(method === 'GET' ? {} : { body }) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.error) {
      const e = json.error || {};
      throw new InstagramError(e.error_user_msg || e.message || `Instagram returned ${res.status}`, { status: res.status, code: e.code, subcode: e.error_subcode, type: e.type });
    }
    return json;
  }

  me() { return this.call('GET', 'me', { fields: 'user_id,username,account_type,media_count' }); }

  // Step 1: make a Reel container from a public video link.
  createReel(userId, { videoUrl, caption, coverUrl, thumbOffsetMs, shareToFeed = true }) {
    return this.call('POST', `${userId}/media`, {
      media_type: 'REELS', video_url: videoUrl, caption,
      share_to_feed: shareToFeed, cover_url: coverUrl, thumb_offset: coverUrl ? undefined : thumbOffsetMs,
    });
  }

  // Step 2: wait until Instagram has finished processing the video.
  containerStatus(containerId) { return this.call('GET', containerId, { fields: 'status_code,status' }); }

  async waitForContainer(containerId, { tries = 60, everyMs = 5000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
    for (let i = 0; i < tries; i++) {
      const s = await this.containerStatus(containerId);
      if (s.status_code === 'FINISHED') return s;
      if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') throw new InstagramError(`Instagram could not process the video (${s.status_code}): ${s.status || ''}`.trim(), s);
      if (s.status_code === 'PUBLISHED') return s;
      await sleep(everyMs);
    }
    throw new InstagramError('Instagram took too long to process the video. Nothing was posted.');
  }

  // Step 3: publish. This is the only call that makes a post public.
  publish(userId, containerId) { return this.call('POST', `${userId}/media_publish`, { creation_id: containerId }); }

  publishingLimit(userId) { return this.call('GET', `${userId}/content_publishing_limit`, { fields: 'config,quota_usage' }); }

  media(mediaId) { return this.call('GET', mediaId, { fields: 'id,permalink,timestamp,media_product_type,like_count,comments_count,caption' }); }

  recentMedia(userId, limit = 25) { return this.call('GET', `${userId}/media`, { fields: 'id,permalink,timestamp,media_product_type,caption', limit }); }

  // Numbers for one post. If Instagram rejects one metric, the rest are still
  // fetched one by one, and the rejected ones are remembered.
  async insights(mediaId, metrics = ['views', 'reach', 'likes', 'comments', 'saved', 'shares', 'reposts', 'total_interactions']) {
    const out = {}; const unsupported = [];
    const read = (json) => { for (const m of json.data || []) out[m.name] = m.values?.[0]?.value ?? m.total_value?.value ?? null; };
    try {
      read(await this.call('GET', `${mediaId}/insights`, { metric: metrics.join(',') }));
    } catch {
      for (const m of metrics) {
        try { read(await this.call('GET', `${mediaId}/insights`, { metric: m })); } catch { unsupported.push(m); }
      }
    }
    return { values: out, unsupported };
  }

  // Long-lived tokens last 60 days. Refreshing gives another 60 days and only
  // works while the token is still valid and at least 24 hours old.
  async refresh() {
    const url = new URL(`${HOST}/refresh_access_token`);
    url.searchParams.set('grant_type', 'ig_refresh_token');
    url.searchParams.set('access_token', this.token);
    const res = await this.fetch(url);
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.access_token) throw new InstagramError(json.error?.message || 'Could not refresh the Instagram sign-in.');
    return { token: json.access_token, expiresIn: json.expires_in };
  }
}
