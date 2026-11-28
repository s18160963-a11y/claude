// Instagram can only fetch a video from a public link. This puts the file in
// a Vercel Blob store under a long random name, hands the link to Instagram,
// and deletes it as soon as Instagram is done (posted or failed).
// The store is a separate one made only for this, never the waitlist.
import { put, del } from '@vercel/blob';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { extname } from 'node:path';

export async function withTempLink(file, token, fn, { putImpl = put, delImpl = del } = {}) {
  const name = `posting-center-temp/${randomBytes(24).toString('hex')}${extname(file) || '.mp4'}`;
  const blob = await putImpl(name, await readFile(file), {
    access: 'public', token, contentType: extname(file).toLowerCase() === '.jpg' ? 'image/jpeg' : 'video/mp4', addRandomSuffix: true,
  });
  try {
    return await fn(blob.url);
  } finally {
    await delImpl(blob.url, { token }).catch(() => {});
  }
}
