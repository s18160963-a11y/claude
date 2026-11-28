// Checks every caption, hashtag and on-screen line against Aplyxa's rules.
// "block" means the Approve button stays off until it is fixed.
// "warn" means look again before approving.

export const COMMON_APP_LINE = 'Common App screen shown with permission. Aplyxa is not affiliated with the Common App.';
export const OPENING_DAY = '2027-08-01';

const negatedBefore = (text, index) => /\b(never|not|doesn'?t|does not|won'?t|will not|no)\b[^.!?]{0,25}$/i.test(text.slice(Math.max(0, index - 40), index));

export function checkText({ caption = '', onScreenText = '', hashtags = [], platform = null, tags = [], today = new Date() } = {}) {
  const issues = [];
  const add = (level, rule, message, match) => issues.push({ level, rule, message, ...(match ? { match } : {}) });
  const tagText = hashtags.map((h) => (h.startsWith('#') ? h : '#' + h)).join(' ');
  const all = [caption, onScreenText, tagText].join('\n');

  // Style
  if (/—/.test(all)) add('block', 'no-em-dash', 'Remove the em dash. Use a period or a comma.', '—');
  if (/–/.test(all)) add('warn', 'no-en-dash', 'An en dash looks like an em dash on a phone. Use a regular hyphen or reword.', '–');
  if (/\s--\s/.test(all)) add('warn', 'no-double-hyphen', 'A double hyphen reads like an em dash. Reword.', '--');
  const emoji = all.match(/\p{Extended_Pictographic}/u);
  if (emoji) add('block', 'no-emoji', 'Remove the emoji or symbol.', emoji[0]);
  if (/\bpurple\b|\bviolet\b|\blavender\b/i.test(all)) add('warn', 'no-purple', 'Purple is off brand. Check this is not about colors used in the video.');

  // Names
  const admitAi = all.match(/\badmit[\s-]*ai\b/i);
  if (admitAi) add('block', 'no-admit-ai', 'Never write "Admit AI". The name is Aplyxa.', admitAi[0]);

  // Admission promises
  const strong = [/\bguarantee(d|s)?\b/i, /\bdream (school|college)\b/i, /\bget (you )?(accepted|admitted|in)\b/i, /\bincrease (your )?(odds|chances)\b/i, /\bboost (your )?(odds|chances)\b/i, /\bwill get (you )?in(to)?\b/i];
  for (const r of strong) { const m = all.match(r); if (m) add('block', 'no-admission-promise', 'This reads like a promise of admission. Aplyxa never promises admission.', m[0]); }
  const soft = all.match(/\b(get into|getting into|got into|accepted|admitted|acceptance)\b/i);
  if (soft) add('warn', 'admission-wording', 'Check this does not suggest Aplyxa gets anyone in.', soft[0]);

  // The coach never writes essays
  const writes = /\b(writes?|writing|wrote|ghostwrites?)\s+(your|the|an?|my)\s+(college\s+)?essays?\b/gi;
  for (const m of all.matchAll(writes)) {
    if (!negatedBefore(all, m.index)) add('block', 'never-writes-essays', 'Aplyxa never writes essays. Say it marks the line to fix and asks questions.', m[0]);
  }

  // Always say the coach is an AI
  if (/\b(coach|counselor|counsellor)\b/i.test(caption + '\n' + onScreenText) && !/\bAI\b/.test(caption + '\n' + onScreenText)) {
    add('block', 'say-it-is-ai', 'This mentions the coach. Say it is an AI coach.');
  }

  // Nothing is available yet
  if (today < new Date(OPENING_DAY + 'T00:00:00')) {
    const m = all.match(/\b(available now|out now|live now|start (using it )?today|try it (now|today|free)|download (it )?now|sign in now)\b/i);
    if (m) add('block', 'not-open-yet', 'Aplyxa opens August 1, 2027. Today people can only join the waitlist.', m[0]);
  }
  const mac = all.match(/\b(mac|desktop|macos)\s+app\b/i);
  if (mac) add('block', 'no-mac-app', 'The Mac app is not out. Do not mention it.', mac[0]);

  // Labels the video needs
  const t = new Set(tags.map((x) => x.toLowerCase()));
  if (t.has('common-app') && !caption.includes(COMMON_APP_LINE) && !onScreenText.includes(COMMON_APP_LINE)) {
    add('block', 'common-app-line', `This video shows the Common App. Add this line to the caption: "${COMMON_APP_LINE}"`);
  }
  if (t.has('example') && !/\bexample\b/i.test(caption + '\n' + onScreenText)) {
    add('warn', 'label-example', 'This video uses example content. Say "example" in the caption, or confirm the video itself says it.');
  }
  if (t.has('ai-generated')) {
    add('warn', 'ai-label', 'This video was made with AI video. Turn on the AI-generated label when you finish it.');
  }

  // Personal details
  const pii = all.match(/[\w.+-]+@[\w-]+\.[\w.]+|\b\d{3}[\s.-]\d{3}[\s.-]\d{4}\b/);
  if (pii) add('warn', 'personal-details', 'This looks like an email or phone number. No personal details.', pii[0]);

  // Platform limits
  if (caption.length + tagText.length > 2200) add('block', 'caption-length', 'Caption and hashtags are over 2,200 characters.');
  if (platform === 'instagram' && hashtags.length > 5) add('warn', 'hashtag-count', 'Instagram has been limiting hashtags per post. Keep it to 5 or fewer.');
  if (platform === 'tiktok' && hashtags.length > 8) add('warn', 'hashtag-count', 'More than 8 hashtags looks spammy on TikTok.');

  return issues;
}

export const hasBlock = (issues) => issues.some((i) => i.level === 'block');

// Flags purple colors in a list of hex codes (used for edit templates).
export function purpleColors(hexes) {
  return hexes.filter((hex) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
    if (!m) return false;
    const n = parseInt(m[1], 16);
    const r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    if (d < 0.12) return false; // grays
    let h;
    if (max === r) h = ((g - b) / d) % 6; else if (max === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
    return h >= 255 && h <= 320;
  });
}
