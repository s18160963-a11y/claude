// Builds a finished video from a recipe: one video plus any number of sound
// layers (music, sound effects, voice), each with its own start time, volume
// and fades. Optional text lines are burned in with the Aplyxa fonts.
//
//   node tools/mix.mjs recipe.json
//
// Recipe example:
// {
//   "video": "/path/clip.mp4",
//   "out": "data/inbox/hook-test-1.mp4",
//   "trim": { "start": 0.5, "end": 11 },
//   "format": "9:16",
//   "keepVideoSound": false,
//   "layers": [
//     { "file": "sounds/riser.wav", "at": 0, "volume": 0.8, "fadeOut": 0.3 },
//     { "file": "sounds/music.mp3", "at": 0.4, "volume": 0.35, "fadeIn": 0.5, "fadeOut": 1.5, "duckUnder": "voice" },
//     { "file": "voice/take3.m4a", "at": 0.6, "volume": 1.0, "name": "voice" }
//   ],
//   "text": [
//     { "say": "Two colleges.", "from": 0, "to": 1.2, "y": 0.18, "size": 92 },
//     { "say": "Up to eight extra essays.", "from": 1.2, "to": 3.5, "y": 0.18, "size": 92, "gold": true }
//   ],
//   "loudness": -14
// }
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { FFMPEG, FORMATS, probe } from '../lib/media.js';
import { checkText, hasBlock } from '../lib/rules.js';

export function buildArgs(r, { fontDir } = {}) {
  const args = ['-y', '-v', 'error'];
  const t0 = r.trim?.start ?? 0; const t1 = r.trim?.end;
  args.push('-ss', String(t0)); if (t1 != null) args.push('-to', String(t1)); args.push('-i', r.video);
  const layers = r.layers || [];
  for (const l of layers) args.push('-i', l.file);

  const f = r.format ? FORMATS[r.format] : null;
  const vf = [];
  if (f) vf.push(`scale=${f.w}:${f.h}:force_original_aspect_ratio=decrease`, `pad=${f.w}:${f.h}:(ow-iw)/2:(oh-ih)/2:color=0x070708`);
  const W = f?.w || r.width || 1080;
  for (const line of r.text || []) {
    const font = line.mono ? 'IBMPlexMono-Medium' : line.serif ? 'Fraunces' : 'HankenGrotesk';
    const fontfile = fontDir ? join(fontDir, `${font}.ttf`) : null;
    const color = line.gold ? '0xEDCB84' : '0xF2F2F0';
    // drawtext cannot wrap, so lines are split on "\n" and each one is shrunk
    // until it fits inside 88% of the frame width (about 0.56 x size per letter).
    const rows = String(line.say).split('\n');
    const longest = Math.max(...rows.map((x) => x.length));
    const size = Math.min(line.size || 80, Math.floor((W * 0.88) / (Math.max(1, longest) * (line.mono ? 0.62 : 0.56))));
    rows.forEach((row, k) => {
      const txt = row.replace(/\\/g, '\\\\\\\\').replace(/'/g, '\u2019').replace(/:/g, '\\:').replace(/%/g, '\\%');
      const y = `h*${line.y ?? 0.15}+${Math.round(k * size * 1.15)}`;
      const box = line.box ? ':box=1:boxcolor=0x070708CC:boxborderw=22' : '';
      vf.push(`drawtext=${fontfile && existsSync(fontfile) ? `fontfile='${fontfile}':` : ''}text='${txt}':fontcolor=${color}:fontsize=${size}:x=(w-text_w)/2:y=${y}:enable='between(t,${line.from ?? 0},${line.to ?? 9999})'${box}:shadowcolor=0x000000AA:shadowx=0:shadowy=3`);
    });
  }
  const fc = [];
  fc.push(`[0:v]${vf.length ? vf.join(',') + ',' : ''}setsar=1,format=yuv420p[v]`);

  const parts = [];
  if (r.keepVideoSound) { fc.push(`[0:a]volume=${r.videoVolume ?? 1}[a0]`); parts.push('[a0]'); }
  layers.forEach((l, i) => {
    const ch = [`adelay=${Math.round((l.at || 0) * 1000)}:all=1`, `volume=${l.volume ?? 1}`];
    if (l.trimTo) ch.unshift(`atrim=0:${l.trimTo}`, 'asetpts=PTS-STARTPTS');
    if (l.fadeIn) ch.push(`afade=t=in:st=${l.at || 0}:d=${l.fadeIn}`);
    fc.push(`[${i + 1}:a]${ch.join(',')}[l${i}]`);
  });
  // Music that should dip when the voice talks (sidechain ducking).
  layers.forEach((l, i) => {
    if (!l.duckUnder) { parts.push(`[l${i}]`); return; }
    const j = layers.findIndex((x) => x.name === l.duckUnder);
    if (j < 0) { parts.push(`[l${i}]`); return; }
    fc.push(`[l${j}]asplit=2[l${j}a][l${j}k]`);
    fc.push(`[l${i}][l${j}k]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=300[d${i}]`);
    parts.push(`[d${i}]`);
    layers[j]._split = true;
  });
  const final = parts.map((p) => { const m = /^\[l(\d+)\]$/.exec(p); return m && layers[m[1]]._split ? `[l${m[1]}a]` : p; });
  const dur = t1 != null ? t1 - t0 : null;
  if (final.length) {
    const fadeTail = layers.map((l, i) => l.fadeOut && dur ? i : -1).filter((i) => i >= 0);
    fc.push(`${final.join('')}amix=inputs=${final.length}:duration=first:normalize=0,loudnorm=I=${r.loudness ?? -14}:TP=-1.5:LRA=11${dur ? `,afade=t=out:st=${Math.max(0, dur - Math.max(0.3, ...fadeTail.map((i) => layers[i].fadeOut)))}:d=${Math.max(0.3, ...fadeTail.map((i) => layers[i].fadeOut || 0))}` : ''}[a]`);
  }
  args.push('-filter_complex', fc.join(';'), '-map', '[v]');
  if (final.length) args.push('-map', '[a]', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000'); else args.push('-an');
  if (dur) args.push('-t', String(dur));
  args.push('-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-r', String(r.fps || 30), '-movflags', '+faststart', r.out);
  return args;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const file = process.argv[2];
  if (!file) { console.error('Usage: node tools/mix.mjs recipe.json'); process.exit(1); }
  const base = dirname(resolve(file));
  const r = JSON.parse(readFileSync(file, 'utf8'));
  const abs = (p) => (p ? resolve(base, p) : p);
  r.video = abs(r.video); r.out = abs(r.out || 'out.mp4'); (r.layers || []).forEach((l) => { l.file = abs(l.file); });
  // On-screen words follow the same rules as captions.
  const issues = checkText({ onScreenText: (r.text || []).map((t) => t.say).join('\n') });
  for (const i of issues) console.log(`${i.level.toUpperCase()}: ${i.message}${i.match ? ` "${i.match}"` : ''}`);
  if (hasBlock(issues)) { console.error('Not rendered: fix the on-screen text first.'); process.exit(2); }
  mkdirSync(dirname(r.out), { recursive: true });
  const fontDir = process.env.PC_FONTS || resolve(dirname(new URL(import.meta.url).pathname), '..', 'ui', 'fonts');
  const res = spawnSync(FFMPEG, buildArgs(r, { fontDir }), { stdio: 'inherit' });
  if (res.status !== 0) process.exit(res.status || 1);
  const info = await probe(r.out);
  console.log(`Made ${r.out}: ${info.width}x${info.height}, ${info.duration.toFixed(2)} s, sound: ${info.hasAudio ? 'yes' : 'no'}`);
  writeFileSync(r.out + '.recipe.json', JSON.stringify(r, null, 2));
}
