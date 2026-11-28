// Reads daily waitlist sign-up counts from aplyxa.com. The site only returns
// counts per day and source, never names or emails.
//   GET https://aplyxa.com/api/waitlist-stats?since=YYYY-MM-DD
//   Authorization: Bearer <token kept in the Keychain>
//   -> { "days": [ { "day": "2026-11-28", "source": "tiktok", "count": 3 } ], "total": 41 }
import { SECRET } from './secrets.js';

export async function refreshWaitlist({ store, secrets, fetchImpl = globalThis.fetch, now = new Date() }) {
  const token = await secrets.get(SECRET.waitlistToken);
  const base = store.settings.waitlist?.url || 'https://aplyxa.com/api/waitlist-stats';
  if (!token) return { skipped: true };
  const since = new Date(now.getTime() - 60 * 86400e3).toISOString().slice(0, 10);
  const url = new URL(base); url.searchParams.set('since', since);
  const res = await fetchImpl(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`aplyxa.com returned ${res.status} for the waitlist numbers`);
  const j = await res.json();
  if (!Array.isArray(j.days)) throw new Error('The waitlist numbers came back in an unexpected shape.');
  // Replace the last 60 days with what the site says now.
  const keep = store.list('waitlist').filter((w) => w.day < since);
  const rows = j.days
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d.day) && Number.isFinite(Number(d.count)))
    .map((d) => ({ id: `${d.day}:${d.source}`, day: d.day, source: String(d.source || 'unknown').slice(0, 20), count: Number(d.count) }));
  store.data.waitlist = [...keep, ...rows];
  store.setSettings({ waitlist: { total: Number(j.total) || null, checkedAt: now.toISOString() } });
  return { days: rows.length, total: j.total };
}
