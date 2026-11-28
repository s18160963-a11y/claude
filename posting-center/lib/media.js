// Reads video facts with ffprobe and makes thumbnails and resized copies with ffmpeg.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';

const run = promisify(execFile);
export const FFMPEG = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'].find(existsSync) || 'ffmpeg';
export const FFPROBE = ['/opt/homebrew/bin/ffprobe', '/usr/local/bin/ffprobe', '/usr/bin/ffprobe'].find(existsSync) || 'ffprobe';

export const FORMATS = {
  '9:16': { w: 1080, h: 1920, use: 'TikTok, Reels, Stories' },
  '4:5': { w: 1080, h: 1350, use: 'Instagram feed' },
  '16:10': { w: 1600, h: 1000, use: 'Website, YouTube' },
};

export async function probe(file) {
  const { stdout } = await run(FFPROBE, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file]);
  const j = JSON.parse(stdout);
  const v = j.streams.find((s) => s.codec_type === 'video');
  const a = j.streams.find((s) => s.codec_type === 'audio');
  const [num, den] = (v?.avg_frame_rate || '0/1').split('/').map(Number);
  return {
    duration: Number(j.format.duration) || 0,
    size: Number(j.format.size) || 0,
    width: v?.width || 0,
    height: v?.height || 0,
    fps: den ? Math.round((num / den) * 100) / 100 : 0,
    videoCodec: v?.codec_name || null,
    audioCodec: a?.codec_name || null,
    hasAudio: !!a,
    aspect: v ? nameAspect(v.width, v.height) : null,
  };
}

export function nameAspect(w, h) {
  const r = w / h;
  let best = null, diff = Infinity;
  for (const [k, f] of Object.entries(FORMATS)) { const d = Math.abs(f.w / f.h - r); if (d < diff) { diff = d; best = k; } }
  return diff < 0.02 ? best : `${w}x${h}`;
}

export async function thumbnail(file, out, atSeconds = 1) {
  await run(FFMPEG, ['-y', '-v', 'error', '-ss', String(atSeconds), '-i', file, '-frames:v', '1', '-vf', 'scale=540:-2', out]);
  return out;
}

// Resizes a video to a platform size. "fit" keeps everything and fills the
// sides with Aplyxa black. "fill" crops to fill the frame.
export async function resize(file, out, format, mode = 'fit') {
  const f = FORMATS[format];
  if (!f) throw new Error('Unknown format ' + format);
  const vf = mode === 'fill'
    ? `scale=${f.w}:${f.h}:force_original_aspect_ratio=increase,crop=${f.w}:${f.h}`
    : `scale=${f.w}:${f.h}:force_original_aspect_ratio=decrease,pad=${f.w}:${f.h}:(ow-iw)/2:(oh-ih)/2:color=0x070708`;
  await run(FFMPEG, ['-y', '-v', 'error', '-i', file, '-vf', vf + ',setsar=1', '-c:v', 'libx264', '-preset', 'slow', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out]);
  return out;
}

// Fingerprint of a file's exact bytes. Used so an approval only covers the
// exact video that was approved.
export function fileHash(file) {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

// What each platform accepts. Checked before Approve is allowed.
export function platformCheck(info, platform) {
  const issues = [];
  const add = (level, message) => issues.push({ level, rule: 'video-spec', message });
  if (info.videoCodec && info.videoCodec !== 'h264' && info.videoCodec !== 'hevc') add('block', `Video codec is ${info.videoCodec}. Use H.264.`);
  if (platform === 'instagram') {
    if (info.duration < 3) add('block', 'Instagram Reels must be at least 3 seconds.');
    if (info.duration > 900) add('block', 'Instagram Reels made through the official system can be up to 15 minutes.');
    // Meta's pages disagree (100 MB and 60 s in one place, 300 MB and 15 min in
    // another), so stay under the smaller numbers unless tested.
    if (info.size > 300 * 1024 * 1024) add('block', 'The file is over 300 MB.');
    else if (info.size > 100 * 1024 * 1024) add('warn', 'The file is over 100 MB. Some Meta pages give 100 MB as the limit.');
    if (info.duration > 60 && info.duration <= 900) add('warn', 'Over 60 seconds. Some Meta pages give 60 seconds as the Reels limit.');
    if (info.aspect !== '9:16' && info.aspect !== '4:5') add('warn', `This video is ${info.aspect}. Reels look best at 9:16.`);
    if (info.fps > 60) add('block', 'Instagram accepts up to 60 frames per second.');
  }
  if (platform === 'tiktok') {
    if (info.duration > 600) add('block', 'TikTok drafts sent from apps can be up to 10 minutes.');
    if (info.aspect !== '9:16') add('warn', `This video is ${info.aspect}. TikTok looks best at 9:16.`);
    if (info.fps > 60) add('block', 'TikTok accepts up to 60 frames per second.');
  }
  return issues;
}
