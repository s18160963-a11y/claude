// Sends one approved post. Every check in approval.js runs again right before
// sending, so nothing goes out that you did not approve in its exact form.
import { sendBlockers } from './approval.js';
import { fileHash } from './media.js';
import { withTempLink } from './tempLink.js';
import { SECRET } from './secrets.js';
import { Instagram } from './instagram.js';
import { TikTok } from './tiktok.js';
import { freshTikTokToken } from './accounts.js';

export async function sendPost({ store, secrets, postId, deps = {} }) {
  const post = store.get('posts', postId);
  if (!post) throw new Error('Post not found.');
  const media = store.get('media', post.mediaId);
  const videoHash = media ? await fileHash(media.path) : null;
  const blockers = sendBlockers({ post, media, videoHash, settings: store.settings });
  if (blockers.length) { store.log('send-refused', { postId, blockers }); return { ok: false, blockers }; }

  // Lock it so a second click or the scheduler cannot send it twice.
  store.update('posts', postId, { status: 'sending', sendStartedAt: new Date().toISOString() });
  store.log('send-start', { postId, platform: post.platform });
  try {
    const result = post.platform === 'instagram'
      ? await sendInstagram({ store, secrets, post, media, deps })
      : await sendTikTok({ store, secrets, post, media, deps });
    store.update('posts', postId, { ...result, sentAt: new Date().toISOString() });
    store.log('send-done', { postId, platform: post.platform, status: result.status });
    return { ok: true, ...result };
  } catch (e) {
    // If the very last Instagram step might have gone through, do not let
    // anything retry it on its own. You check Instagram first.
    const status = e.maybePosted ? 'check-instagram' : 'failed';
    store.update('posts', postId, { status, error: e.message });
    store.log('send-failed', { postId, platform: post.platform, error: e.message, status });
    return { ok: false, error: e.message, status };
  }
}

async function sendInstagram({ store, secrets, post, media, deps }) {
  const token = await secrets.get(SECRET.igToken);
  const blobToken = await secrets.get(SECRET.blobToken);
  if (!token) throw new Error('Instagram is not connected.');
  if (!blobToken) throw new Error('The temporary upload store is not connected.');
  const s = store.settings.instagram;
  const ig = deps.instagram || new Instagram({ token, apiVersion: s.apiVersion, tokenIn: s.tokenIn || 'header' });
  const linkFn = deps.withTempLink || withTempLink;
  const cover = post.coverMediaId ? store.get('media', post.coverMediaId) : null;

  return linkFn(media.path, blobToken, async (videoUrl) => {
    const make = async (coverUrl) => {
      const c = await ig.createReel(s.userId, {
        videoUrl, coverUrl, caption: fullCaption(post),
        thumbOffsetMs: post.coverAt != null ? Math.round(post.coverAt * 1000) : undefined,
      });
      await ig.waitForContainer(c.id, deps.waitOpts);
      let published;
      try { published = await ig.publish(s.userId, c.id); }
      catch (e) { if (!e.detail?.code) e.maybePosted = true; throw e; } // network trouble: unknown result
      let permalink = null;
      try { permalink = (await ig.media(published.id)).permalink; } catch {}
      return { status: 'posted', remote: { containerId: c.id, mediaId: published.id, permalink } };
    };
    return cover ? linkFn(cover.path, blobToken, make) : make(undefined);
  });
}

async function sendTikTok({ store, secrets, post, media, deps }) {
  const token = deps.tiktokToken || await freshTikTokToken({ store, secrets });
  const tt = deps.tiktok || new TikTok({ accessToken: token });
  const { publishId } = await tt.uploadDraft(media.path);
  let state = null;
  try { state = (await tt.status(publishId)).status; } catch {}
  // The caption cannot be sent with a draft. The app shows it with a Copy
  // button so you paste it in TikTok when you finish the draft.
  return { status: 'in-tiktok-drafts', remote: { publishId, lastStatus: state } };
}

export const fullCaption = (post) => [post.caption?.trim(), (post.hashtags || []).map((h) => (h.startsWith('#') ? h : '#' + h)).join(' ')].filter(Boolean).join('\n\n');
