// An approval covers one exact post: the exact video bytes, platform, caption,
// hashtags and cover. If any of those change after you click Approve, the
// approval no longer matches and the post goes back to needing your click.
import { createHash } from 'node:crypto';
import { checkText, hasBlock } from './rules.js';
import { platformCheck } from './media.js';

export function approvalFingerprint(post, videoHash) {
  const parts = [videoHash, post.platform, post.caption || '', (post.hashtags || []).join(' '), String(post.coverAt ?? ''), post.coverMediaId || ''];
  return createHash('sha256').update(parts.join('\u0000')).digest('hex');
}

export function issuesFor(post, media) {
  return [
    ...checkText({ caption: post.caption, onScreenText: media?.onScreenText || '', hashtags: post.hashtags || [], platform: post.platform, tags: media?.tags || [] }),
    ...(media?.info ? platformCheck(media.info, post.platform) : [{ level: 'block', rule: 'video-missing', message: 'The video file could not be read.' }]),
  ];
}

// Every reason a post may not be sent right now. Empty list = OK to send.
export function sendBlockers({ post, media, videoHash, settings, now = new Date() }) {
  const why = [];
  if (!settings.postingEnabled) why.push('Posting is switched off in Settings.');
  if (!post.approval) why.push('Not approved.');
  else if (post.approval.fingerprint !== approvalFingerprint(post, videoHash)) why.push('The post changed after it was approved. Approve it again.');
  if (post.status !== 'approved') why.push(`Status is "${post.status}", not "approved".`);
  if (post.scheduledFor && new Date(post.scheduledFor) > now) why.push('Its scheduled time has not come yet.');
  if (hasBlock(issuesFor(post, media))) why.push('It breaks a rule. Fix the red items.');
  if (post.platform !== 'instagram' && post.platform !== 'tiktok') why.push('Unknown platform.');
  return why;
}
