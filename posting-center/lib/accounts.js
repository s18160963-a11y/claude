// Keeps the Instagram and TikTok sign-ins fresh.
import { SECRET } from './secrets.js';
import { Instagram } from './instagram.js';
import { refreshToken } from './tiktok.js';

const DAY = 24 * 3600 * 1000;

// Instagram long-lived sign-ins last 60 days. Refresh when 20 days are left,
// so a few missed days never let it lapse.
export async function keepInstagramFresh({ store, secrets, now = Date.now(), fetchImpl }) {
  const token = await secrets.get(SECRET.igToken);
  const s = store.settings.instagram;
  if (!token || !s.tokenExpiresAt) return { refreshed: false };
  const left = new Date(s.tokenExpiresAt).getTime() - now;
  if (left > 20 * DAY) return { refreshed: false, daysLeft: Math.floor(left / DAY) };
  const r = await new Instagram({ token, apiVersion: s.apiVersion, fetchImpl }).refresh();
  await secrets.set(SECRET.igToken, r.token);
  store.setSettings({ instagram: { tokenExpiresAt: new Date(now + r.expiresIn * 1000).toISOString() } });
  store.log('instagram-token-refreshed');
  return { refreshed: true, daysLeft: Math.floor(r.expiresIn / 86400) };
}

// TikTok access lasts 24 hours and is renewed with the refresh token
// (good for a year).
export async function freshTikTokToken({ store, secrets, now = Date.now(), fetchImpl }) {
  const s = store.settings.tiktok;
  const access = await secrets.get(SECRET.ttAccess);
  if (access && s.accessExpiresAt && new Date(s.accessExpiresAt).getTime() - now > 10 * 60 * 1000) return access;
  const rt = await secrets.get(SECRET.ttRefresh);
  const secret = await secrets.get(SECRET.ttClientSecret);
  if (!rt || !secret || !s.clientKey) throw new Error('TikTok is not connected.');
  const t = await refreshToken({ clientKey: s.clientKey, clientSecret: secret, refreshToken: rt, fetchImpl });
  await saveTikTokTokens({ store, secrets, t, now });
  return t.access_token;
}

export async function saveTikTokTokens({ store, secrets, t, now = Date.now() }) {
  await secrets.set(SECRET.ttAccess, t.access_token);
  if (t.refresh_token) await secrets.set(SECRET.ttRefresh, t.refresh_token);
  store.setSettings({ tiktok: {
    openId: t.open_id || store.settings.tiktok.openId,
    scope: t.scope,
    accessExpiresAt: new Date(now + t.expires_in * 1000).toISOString(),
    ...(t.refresh_expires_in ? { refreshExpiresAt: new Date(now + t.refresh_expires_in * 1000).toISOString() } : {}),
  } });
}
