# Aplyxa Posting Center: notes for Claude

Kobe's own app for making, approving and posting Aplyxa videos. Read
`../POSTING-CENTER-BRIEF.md` and `../START-HERE.md` (in `aplyxa-social`) for the
brand facts and rules. Kobe is not technical: plain words, click-by-click steps,
a recommended option first, screenshots before anything goes live.

## Hard rules (never break)
- Only the Aplyxa Instagram and TikTok. Never connect or automate the Whop or
  other clipping-campaign accounts.
- Official systems only: Instagram API with Instagram Login, TikTok Login Kit
  for Desktop and Content Posting API. No browser automation of posting, no
  scraping, no unofficial tools.
- Nothing posts without Kobe clicking Approve on that exact post, and the
  posting switch in Settings being on. Never bypass `lib/approval.js` or
  `lib/sender.js`, never set `postingEnabled` yourself, never call
  `/api/posts/:id/approve` or `/send` for him.
- TikTok is drafts only (`video.upload`). Do not build or apply for Direct Post.
- No engagement automation of any kind.
- Never ask for or print tokens, keys or passwords. They live in the Keychain
  under "Aplyxa Posting Center".
- Content: never promise admission; say the coach is an AI and never writes
  essays; label example content; Common App line on anything showing it; no em
  dashes, no emoji, no purple; black #070708 and gold #EDCB84; never "Admit AI";
  never mention the Mac app of Aplyxa itself (not out). `lib/rules.js` checks this.

## How editing works
Kobe describes an edit. You make it with code, never by clicking an editor:
- `tools/mix.mjs recipe.json`: trim, resize (9:16, 4:5, 16:10), layered sound
  (music, effects, voice, ducking, loudness to -14 LUFS), burned-in text.
- `../tools/video-strip/` (strip.py + render.mjs): smooth scrolling videos of
  real Aplyxa screens. Always check frames after rendering; a missing picture
  once rendered blank white.
- Put finished files in `data/inbox/`. The app picks them up within 10
  minutes, or right away with Library > Check folders now.
- For several versions, render them in parallel (separate helpers), name them
  `hook-a.mp4`, `hook-b.mp4`, and let Kobe pick in the app.
- Sounds: only files Kobe made, CC0 effects, or music whose license covers
  business social posts. Write the source and license in `sounds/LICENSES.md`
  before using a file. Never copyrighted songs. Trending TikTok sounds are
  added by Kobe in TikTok when finishing the draft.

## Layout
- `server/app.js`: local server (127.0.0.1:47615, key-protected) and background jobs.
- `lib/`: store, Keychain secrets, rules, media, approval, sender, Instagram,
  TikTok, metrics, temporary Vercel Blob links.
- `ui/`: the window (plain HTML, CSS, JS).
- `electron/main.cjs`: the Mac app wrapper.
- `data/` (not in git): `db.json`, thumbnails, `inbox/`.
- Tests: `npm test` (fake servers only, never real accounts).
