// The app window. Plain JavaScript, no build step.
const KEY = new URLSearchParams(location.hash.slice(1)).get('k') || sessionStorage.getItem('pc-key') || '';
sessionStorage.setItem('pc-key', KEY);
if (location.hash) history.replaceState(null, '', location.pathname);

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fileUrl = (kind, id) => `/file/${kind}/${id}?k=${encodeURIComponent(KEY)}`;
const STATUS = { draft: 'Draft', approved: 'Approved', sending: 'Sending', posted: 'Posted', 'in-tiktok-drafts': 'In TikTok drafts', 'posted-on-tiktok': 'Posted on TikTok', failed: 'Failed', 'check-instagram': 'Check Instagram' };
const PLAT = { instagram: 'Instagram', tiktok: 'TikTok' };
const fmtNum = (n) => (n == null ? '–' : Number(n).toLocaleString());
const fmtWhen = (iso) => (iso ? new Date(iso).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'Not scheduled');

async function api(method, path, body) {
  const r = await fetch(path, { method, headers: { 'Content-Type': 'application/json', 'X-PC-Key': KEY }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Error ${r.status}`);
  return j;
}
function toast(msg, err = false) {
  const t = $('#toast'); t.textContent = msg; t.className = 'show' + (err ? ' err' : '');
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.className = ''; }, err ? 6000 : 2600);
}
const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };

let state = null; let view = 'queue'; let weekStart = startOfWeek(new Date()); let editing = null;
// The calendar shows 7 days starting today, so the coming days are always in view.
function startOfWeek(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }

async function loadState() {
  state = await api('GET', '/api/state');
  const pill = $('#postingPill');
  pill.textContent = state.settings.postingEnabled ? 'Posting on' : 'Posting off';
  pill.className = 'pill' + (state.settings.postingEnabled ? ' on' : '');
}

document.querySelectorAll('#nav button').forEach((b) => b.addEventListener('click', () => go(b.dataset.view)));
async function go(v) {
  view = v; editing = null;
  document.querySelectorAll('#nav button').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
  await render();
}
async function render() {
  try {
    await loadState();
    if (editing) return renderEditor(editing);
    ({ queue: renderQueue, library: renderLibrary, results: renderResults, waitlist: renderWaitlist, settings: renderSettings })[view]();
  } catch (e) {
    $('#view').innerHTML = `<div class="card"><h2>Cannot reach the app</h2><p class="muted">${esc(e.message)}</p></div>`;
  }
}

// ---------------- Queue ----------------
async function renderQueue() {
  const posts = await api('GET', '/api/posts');
  const days = [...Array(7)].map((_, i) => { const d = new Date(weekStart); d.setDate(d.getDate() + i); return d; });
  const same = (a, b) => a.toDateString() === b.toDateString();
  const unscheduled = posts.filter((p) => !p.scheduledFor && !p.sentAt);
  const chip = (p) => `<button class="pchip" data-id="${p.id}"><span class="plat">${PLAT[p.platform]}</span> <span class="status ${p.status}">${STATUS[p.status] || p.status}</span><br>${esc((p.caption || '(no caption)').slice(0, 60))}<br><span class="faint">${p.scheduledFor ? new Date(p.scheduledFor).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''}</span></button>`;
  $('#view').innerHTML = `
    <div class="row"><div><h1>Queue</h1><p class="sub">What goes out when. Nothing goes out until you approve that exact post${state.settings.postingEnabled ? '.' : ', and posting is switched off right now.'}</p></div>
      <div class="spacer"></div><button class="btn gold" id="newPost">New post</button></div>
    <div class="row"><button class="btn" id="prevW">Back 7 days</button><button class="btn" id="thisW">From today</button><button class="btn" id="nextW">Forward 7 days</button>
      <span class="muted">${days[0].toLocaleDateString([], { month: 'long', day: 'numeric' })} to ${days[6].toLocaleDateString([], { month: 'long', day: 'numeric' })}</span></div>
    <div class="week">${days.map((d) => `<div class="day ${same(d, new Date()) ? 'today' : ''}"><h4>${d.toLocaleDateString([], { weekday: 'short' })} <b>${d.getDate()}</b></h4>
      ${posts.filter((p) => p.scheduledFor && same(new Date(p.scheduledFor), d)).sort((a, b) => a.scheduledFor.localeCompare(b.scheduledFor)).map(chip).join('')}</div>`).join('')}</div>
    <h2>Not scheduled yet</h2>
    <div class="list">${unscheduled.length ? unscheduled.map((p) => `<div class="lrow" data-id="${p.id}"><img src="${fileUrl('thumb', p.mediaId)}" alt="" onerror="this.style.visibility='hidden'"><div><span class="plat chip gold">${PLAT[p.platform]}</span> <span class="status ${p.status}">${STATUS[p.status]}</span><div>${esc(p.caption || '(no caption)')}</div></div><div class="faint small">${p.issues.filter((i) => i.level === 'block').length ? `<span class="chip red">${p.issues.filter((i) => i.level === 'block').length} to fix</span>` : ''}</div></div>`).join('') : '<p class="muted">Nothing here. Click New post, or Use in post from the Library.</p>'}</div>`;
  $('#newPost').onclick = () => openEditor(null);
  $('#prevW').onclick = () => { weekStart.setDate(weekStart.getDate() - 7); renderQueue(); };
  $('#nextW').onclick = () => { weekStart.setDate(weekStart.getDate() + 7); renderQueue(); };
  $('#thisW').onclick = () => { weekStart = startOfWeek(new Date()); renderQueue(); };
  document.querySelectorAll('[data-id]').forEach((el) => { el.onclick = () => openEditor(el.dataset.id); });
}

// ---------------- Editor ----------------
async function openEditor(id, preset = {}) {
  if (!id) {
    const media = (await api('GET', '/api/media')).filter((m) => m.kind === 'video');
    if (!media.length) return toast('Add a video to the Library first.', true);
    const p = await api('POST', '/api/posts', { mediaId: preset.mediaId || media[0].id, platform: preset.platform || 'instagram' });
    id = p.id;
  }
  editing = id; renderEditor(id);
}

async function renderEditor(id) {
  const [posts, media] = await Promise.all([api('GET', '/api/posts'), api('GET', '/api/media')]);
  const p = posts.find((x) => x.id === id);
  if (!p) { editing = null; return go(view); }
  const m = media.find((x) => x.id === p.mediaId);
  const videos = media.filter((x) => x.kind === 'video');
  const sent = !['draft', 'approved', 'failed'].includes(p.status);
  const blocks = p.issues.filter((i) => i.level === 'block'); const warns = p.issues.filter((i) => i.level === 'warn');
  const handle = p.platform === 'instagram' ? (state.connections.instagram.username || 'aplyxa') : (state.connections.tiktok.username || 'aplyxa');
  const localDT = p.scheduledFor ? toLocalInput(p.scheduledFor) : '';
  $('#view').innerHTML = `
    <div class="row"><button class="btn" id="back">Back</button><h1 style="margin-left:8px">${PLAT[p.platform]} post</h1><span class="status ${p.status}">${STATUS[p.status]}</span><div class="spacer"></div>
      ${!sent ? '<button class="btn danger" id="del">Delete</button>' : ''}</div>
    <div class="editor" style="margin-top:18px">
      <div>
        <div class="phone">
          ${m ? `<video src="${fileUrl('video', m.id)}" autoplay muted loop playsinline></video>` : '<div class="novid">No video</div>'}
          <div class="topbar">${p.platform === 'instagram' ? 'Reels' : 'For You'}</div>
          <div class="rail">${p.platform === 'instagram'
            ? `<span>${icon('heart')}</span><span>${icon('chat')}</span><span>${icon('send')}</span><span>${icon('save')}</span>`
            : `<span>${icon('heart')}</span><span>${icon('chat')}</span><span>${icon('save')}</span><span>${icon('send')}</span>`}</div>
          <div class="ov"><div class="who"><i></i>${esc(handle)}</div><div class="cap">${esc(p.fullCaption)}</div>${p.fullCaption.length > 90 ? '<span class="more">more</span>' : ''}</div>
        </div>
        <p class="faint small" style="width:340px">How it will look on a phone. The real app adds its own buttons and may cut the caption at a slightly different spot.${p.platform === 'tiktok' ? ' TikTok drafts do not carry the caption: you paste it when you finish the draft.' : ''}</p>
        ${m?.info ? `<p class="small muted">${esc(m.name)} · ${m.info.width}x${m.info.height} · ${m.info.duration.toFixed(1)} s · ${m.info.hasAudio ? 'has sound' : 'no sound'}</p>` : ''}
      </div>
      <div>
        <div class="grid2">
          <div class="field"><span class="label">Platform</span><select id="platform" ${sent ? 'disabled' : ''}><option value="instagram" ${p.platform === 'instagram' ? 'selected' : ''}>Instagram (posts on Approve and Send)</option><option value="tiktok" ${p.platform === 'tiktok' ? 'selected' : ''}>TikTok (goes to your drafts)</option></select></div>
          <div class="field"><span class="label">Video</span><select id="mediaId" ${sent ? 'disabled' : ''}>${videos.map((v) => `<option value="${v.id}" ${v.id === p.mediaId ? 'selected' : ''}>${esc(v.name)} (${v.info?.aspect || '?'})</option>`).join('')}</select></div>
        </div>
        <div class="field"><span class="label">Caption</span><textarea id="caption" ${sent ? 'disabled' : ''} placeholder="Write the caption. Say the coach is an AI. No em dashes, no emoji.">${esc(p.caption)}</textarea><div class="counter" id="count"></div></div>
        <div class="field"><span class="label">Hashtags (space between them)</span><input type="text" id="hashtags" ${sent ? 'disabled' : ''} value="${esc((p.hashtags || []).map((h) => '#' + h).join(' '))}"></div>
        <div class="grid2">
          <div class="field"><span class="label">When</span><input type="datetime-local" id="when" ${sent ? 'disabled' : ''} value="${localDT}"><div class="faint small">Leave empty to send only when you click Send.</div></div>
          ${p.platform === 'instagram' ? `<div class="field"><span class="label">Cover frame (seconds in)</span><input type="number" id="coverAt" min="0" step="0.1" ${sent ? 'disabled' : ''} value="${p.coverAt ?? ''}" placeholder="Instagram picks"></div>` : '<div></div>'}
        </div>
        ${!sent ? '<div class="row" style="margin-bottom:18px"><button class="btn" id="save">Save changes</button><span class="faint small">Saving an approved post takes the approval away.</span></div>' : ''}
        <span class="label">Checks</span>
        <ul class="issues">${blocks.map((i) => `<li class="block">${esc(i.message)}${i.match ? ` <b>"${esc(i.match)}"</b>` : ''}</li>`).join('')}${warns.map((i) => `<li class="warn">${esc(i.message)}${i.match ? ` <b>"${esc(i.match)}"</b>` : ''}</li>`).join('')}${!p.issues.length ? '<li class="ok">Passes every rule.</li>' : ''}</ul>
        <div style="margin-top:18px">${approveBox(p)}</div>
        ${p.error ? `<p class="bad small">Last error: ${esc(p.error)}</p>` : ''}
        ${p.remote?.permalink ? `<p><a href="${esc(p.remote.permalink)}" target="_blank">Open on Instagram</a></p>` : ''}
      </div>
    </div>`;
  const cap = $('#caption'); const cnt = () => { $('#count').textContent = `${cap.value.length} / 2200`; }; cnt(); cap.oninput = cnt;
  $('#back').onclick = () => go(view);
  if ($('#del')) $('#del').onclick = guard(async () => { if (!confirm('Delete this post?')) return; await api('DELETE', '/api/posts/' + p.id); go(view); });
  if ($('#save')) $('#save').onclick = guard(async () => { await save(p); toast('Saved'); renderEditor(id); });
  $('#platform') && ($('#platform').onchange = guard(async () => { await save(p); renderEditor(id); }));
  $('#mediaId') && ($('#mediaId').onchange = guard(async () => { await save(p); renderEditor(id); }));
  wireApprove(p);
}

function toLocalInput(iso) { const d = new Date(iso); const z = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}T${z(d.getHours())}:${z(d.getMinutes())}`; }
async function save(p) {
  const when = $('#when')?.value; const cover = $('#coverAt')?.value;
  return api('PATCH', '/api/posts/' + p.id, {
    platform: $('#platform').value, mediaId: $('#mediaId').value, caption: $('#caption').value,
    hashtags: $('#hashtags').value, scheduledFor: when ? new Date(when).toISOString() : null,
    coverAt: cover === '' || cover == null ? null : Number(cover),
  });
}

function approveBox(p) {
  const on = state.settings.postingEnabled;
  if (p.status === 'draft' || p.status === 'failed') {
    return `<div class="approvebox"><h2>Approve</h2><p class="small">You are approving exactly what is on this screen: this video file, this caption, these hashtags${p.platform === 'instagram' ? ' and this cover' : ''}. Any change afterwards takes the approval away.</p>
      <p class="small muted">${p.scheduledFor ? `It will go out ${esc(fmtWhen(p.scheduledFor))}, if posting is on then.` : 'It will wait until you click Send.'} ${p.platform === 'tiktok' ? 'TikTok gets it as a draft in your inbox. You add a sound if you want, paste the caption, and press Post in the TikTok app.' : 'Instagram posts it through the official system.'}</p>
      <div class="row"><button class="btn gold" id="approve" ${p.canApprove ? '' : 'disabled'}>Approve this exact post</button>${p.canApprove ? '' : '<span class="bad small">Fix the red items first.</span>'}</div></div>`;
  }
  if (p.status === 'approved') {
    return `<div class="approvebox"><h2>Approved</h2><p class="small">${p.approvedStillValid ? 'Still matches what you approved.' : '<span class="bad">The video file changed on disk after approval. It will not be sent. Unapprove and check it again.</span>'}</p>
      <p class="small muted">${p.scheduledFor ? 'Scheduled for ' + esc(fmtWhen(p.scheduledFor)) + '.' : 'Not scheduled. It goes out only when you click Send.'} ${on ? '' : 'Posting is switched off, so nothing will go out until you switch it on in Settings.'}</p>
      <div class="row"><button class="btn" id="unapprove">Unapprove</button><button class="btn gold" id="sendNow" ${on && p.approvedStillValid ? '' : 'disabled'}>${p.platform === 'tiktok' ? 'Send to TikTok drafts now' : 'Post to Instagram now'}</button></div></div>`;
  }
  if (p.status === 'in-tiktok-drafts') {
    return `<div class="approvebox"><h2>In your TikTok drafts</h2><p class="small">Open TikTok, tap the notification in your inbox, add a sound if you want, paste the caption and press Post.</p><div class="row"><button class="btn gold" id="copyCap">Copy caption</button></div></div>`;
  }
  return `<div class="approvebox"><h2>${esc(STATUS[p.status] || p.status)}</h2><p class="small muted">${p.sentAt ? 'Sent ' + esc(fmtWhen(p.sentAt)) : ''}</p>${p.platform === 'tiktok' ? '<button class="btn" id="copyCap">Copy caption</button>' : ''}${p.status === 'check-instagram' ? '<p class="small bad">The app could not tell if Instagram posted it. Check the Aplyxa Instagram before doing anything else. The app will not try again on its own.</p>' : ''}</div>`;
}
function wireApprove(p) {
  if ($('#approve')) $('#approve').onclick = guard(async () => {
    // Send the fingerprint of what is on screen. The app refuses if anything changed since.
    const fp = await fingerprintOnScreen(p);
    await api('POST', `/api/posts/${p.id}/approve`, { fingerprint: fp });
    toast('Approved'); renderEditor(p.id);
  });
  if ($('#unapprove')) $('#unapprove').onclick = guard(async () => { await api('POST', `/api/posts/${p.id}/unapprove`); renderEditor(p.id); });
  if ($('#sendNow')) $('#sendNow').onclick = guard(async () => {
    const what = p.platform === 'tiktok' ? 'Send this video to your TikTok drafts now?' : 'Post this to the Aplyxa Instagram now? It will be public.';
    if (!confirm(what)) return;
    const r = await api('POST', `/api/posts/${p.id}/send`);
    if (!r.ok) toast((r.blockers || [r.error]).join(' '), true); else toast(p.platform === 'tiktok' ? 'Sent to your TikTok drafts' : 'Posted');
    renderEditor(p.id);
  });
  if ($('#copyCap')) $('#copyCap').onclick = guard(async () => { await navigator.clipboard.writeText(p.fullCaption); toast('Caption copied'); });
}
async function fingerprintOnScreen(p) {
  // Unsaved edits on screen must be saved first, so what you see is what is approved.
  const unsaved = $('#caption') && ($('#caption').value !== (p.caption || '') || $('#hashtags').value.trim() !== (p.hashtags || []).map((h) => '#' + h).join(' '));
  if (unsaved) throw new Error('Save your changes first, then approve.');
  const media = (await api('GET', '/api/media')).find((m) => m.id === p.mediaId);
  const parts = [media.hash, p.platform, p.caption || '', (p.hashtags || []).join(' '), String(p.coverAt ?? ''), p.coverMediaId || ''];
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(parts.join('\u0000')));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function icon(n) {
  const d = { heart: 'M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z', chat: 'M4 5h16v11H8l-4 4z', send: 'M3 11l18-7-7 18-2-8z', save: 'M6 3h12v18l-6-4-6 4z' }[n];
  return `<svg viewBox="0 0 24 24"><path d="${d}"/></svg>`;
}

// ---------------- Library ----------------
let libFilter = '';
async function renderLibrary() {
  const [media, posts] = await Promise.all([api('GET', '/api/media'), api('GET', '/api/posts')]);
  const postedIds = new Set(posts.filter((p) => p.sentAt).map((p) => p.mediaId));
  const allTags = [...new Set(media.flatMap((m) => m.tags || []))].sort();
  const shown = media.filter((m) => !libFilter || (libFilter === 'posted' ? postedIds.has(m.id) : libFilter === 'not-posted' ? !postedIds.has(m.id) : (m.tags || []).includes(libFilter) || m.kind === libFilter));
  $('#view').innerHTML = `
    <div class="row"><div><h1>Library</h1><p class="sub">Every video, sound and picture. New files in the watched folders show up on their own.</p></div><div class="spacer"></div><button class="btn" id="scan">Check folders now</button></div>
    <div class="card" style="margin-bottom:16px"><span class="label">Watched folders</span><div class="small muted">${state.watch.map(esc).join('<br>')}</div>
      <div class="row" style="margin-top:10px"><input type="text" id="addPath" placeholder="Or paste the full path of a file on this Mac" style="flex:1"><button class="btn" id="add">Add</button></div></div>
    <div class="row" style="margin-bottom:14px"><span class="label" style="margin:0">Show</span>
      ${['', 'video', 'sound', 'image', 'posted', 'not-posted', ...allTags].map((t) => `<button class="chip ${libFilter === t ? 'gold' : ''}" data-f="${esc(t)}" style="cursor:pointer;background:none">${esc(t || 'everything')}</button>`).join('')}</div>
    <div class="lib">${shown.map((m) => `<div class="mcard"><div class="th">${m.thumb ? `<img src="${fileUrl('thumb', m.id)}" alt="">` : m.kind === 'image' ? `<img src="${fileUrl('video', m.id)}" alt="">` : `<span class="faint">${m.kind}</span>`}</div>
      <div class="body"><div class="name">${esc(m.name)}</div><div class="small muted">${m.info ? `${m.info.aspect} · ${m.info.duration.toFixed(1)} s` : m.kind}${postedIds.has(m.id) ? ' · <span class="ok">posted</span>' : ''}</div>
      <div style="margin:6px 0">${(m.tags || []).map((t) => `<span class="chip ${t === 'common-app' || t === 'example' ? 'gold' : ''}">${esc(t)}</span>`).join('')}</div>
      <div class="row"><button class="btn small" data-tags="${m.id}">Tags</button>${m.kind === 'video' ? `<button class="btn small" data-ig="${m.id}">Instagram post</button><button class="btn small" data-tt="${m.id}">TikTok post</button>` : ''}</div></div></div>`).join('') || '<p class="muted">Nothing yet.</p>'}</div>
    <p class="faint small" style="margin-top:18px">Tags "common-app", "example" and "ai-generated" turn on the matching caption checks.</p>`;
  $('#scan').onclick = guard(async () => { await api('POST', '/api/media/scan'); renderLibrary(); toast('Folders checked'); });
  $('#add').onclick = guard(async () => { await api('POST', '/api/media/import', { path: $('#addPath').value.trim() }); renderLibrary(); toast('Added'); });
  document.querySelectorAll('[data-f]').forEach((b) => { b.onclick = () => { libFilter = b.dataset.f; renderLibrary(); }; });
  document.querySelectorAll('[data-tags]').forEach((b) => { b.onclick = guard(async () => {
    const m = media.find((x) => x.id === b.dataset.tags);
    const v = prompt('Tags, separated by commas', (m.tags || []).join(', '));
    if (v == null) return;
    await api('PATCH', '/api/media/' + m.id, { tags: v.split(',') }); renderLibrary();
  }); });
  document.querySelectorAll('[data-ig]').forEach((b) => { b.onclick = guard(() => openEditor(null, { mediaId: b.dataset.ig, platform: 'instagram' })); });
  document.querySelectorAll('[data-tt]').forEach((b) => { b.onclick = guard(() => openEditor(null, { mediaId: b.dataset.tt, platform: 'tiktok' })); });
}

// ---------------- Results ----------------
async function renderResults() {
  const r = await api('GET', '/api/results');
  const w = r.week;
  const n = (row, k) => { const v = row.numbers.values[k]; if (v == null) return '<span class="faint">–</span>'; return fmtNum(v) + (row.numbers.from[k] === 'typed-in' ? ' <span class="typed">typed in</span>' : ''); };
  $('#view').innerHTML = `
    <div class="row"><div><h1>Results</h1><p class="sub">From Instagram's and TikTok's official systems. New posts are checked every hour for 3 days. Meta can still take up to 48 hours to fill in its numbers.</p></div><div class="spacer"></div><button class="btn" id="refresh">Check now</button></div>
    <h2>Last 7 days</h2>
    <div class="stats">${[['Posts', w.posts], ['Views', w.views], ['Likes', w.likes], ['Saves', w.saves], ['Shares', w.shares], ['Reposts', w.reposts], ['Comments', w.comments]].map(([k, v]) => `<div class="stat"><span class="label">${k}</span><b>${fmtNum(v)}</b></div>`).join('')}
      <div class="stat"><span class="label">Waitlist sign-ups</span><b>${Object.keys(w.signups).length ? fmtNum(Object.values(w.signups).reduce((a, b) => a + b, 0)) : '–'}</b><span class="small muted">${Object.entries(w.signups).map(([k, v]) => `${esc(k)}: ${v}`).join(' · ') || 'Not connected yet'}</span></div></div>
    ${w.best ? `<div class="card" style="margin-bottom:24px"><span class="label">Best post this week</span><div>${PLAT[w.best.platform]}: ${esc(w.best.caption?.slice(0, 120) || '')} <b class="ok">${fmtNum(w.best.views)} views</b></div></div>` : ''}
    <h2>Every post</h2>
    <table><thead><tr><th>Post</th><th>Views</th><th>Likes</th><th>Comments</th><th>Saves</th><th>Shares</th><th>Reposts</th><th>Checked</th><th></th></tr></thead><tbody>
    ${r.posts.map((p) => `<tr><td><span class="chip gold">${PLAT[p.platform]}</span> <span class="status ${p.status}">${STATUS[p.status]}</span><div class="small">${esc((p.caption || '').slice(0, 70))}</div><div class="faint small">${esc(fmtWhen(p.sentAt))}</div>
      ${p.platform === 'tiktok' && !p.remote?.videoId ? `<select data-link="${p.id}" class="small" style="margin-top:6px"><option value="">Which TikTok video is this?</option>${r.tiktokVideos.map((v) => `<option value="${esc(v.id)}">${esc(new Date(v.create_time * 1000).toLocaleString())}: ${esc((v.title || '').slice(0, 40))}</option>`).join('')}</select>` : ''}</td>
      <td class="num">${n(p, 'views')}</td><td class="num">${n(p, 'likes')}</td><td class="num">${n(p, 'comments')}</td><td class="num">${p.numbers.values.saved != null ? n(p, 'saved') : n(p, 'saves')}</td><td class="num">${n(p, 'shares')}</td><td class="num">${n(p, 'reposts')}</td>
      <td class="small faint">${p.numbers.checkedAt ? esc(new Date(p.numbers.checkedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })) : 'not yet'}</td>
      <td><button class="btn small" data-type="${p.id}">Type in</button></td></tr>`).join('') || '<tr><td colspan="9" class="muted">Nothing sent yet.</td></tr>'}
    </tbody></table>
    <p class="faint small">TikTok's official system does not give apps saves (favorites, the yellow bookmark) or reposts. Read them in TikTok Studio and use Type in. Instagram reposts come from Instagram when it provides them.</p>`;
  $('#refresh').onclick = guard(async () => { const x = await api('POST', '/api/metrics/refresh'); toast(x.errors.length ? x.errors[0] : `Updated ${x.instagram + x.tiktok} posts`, !!x.errors.length); renderResults(); });
  document.querySelectorAll('[data-link]').forEach((s) => { s.onchange = guard(async () => { if (!s.value) return; await api('POST', `/api/posts/${s.dataset.link}/link-tiktok`, { videoId: s.value }); renderResults(); }); });
  document.querySelectorAll('[data-type]').forEach((b) => { b.onclick = guard(async () => {
    const p = r.posts.find((x) => x.id === b.dataset.type);
    const keys = p.platform === 'tiktok' ? ['saves', 'reposts'] : ['reposts'];
    const vals = {};
    for (const k of keys) { const v = prompt(`${k[0].toUpperCase() + k.slice(1)} for this post (leave empty to skip)`, ''); if (v == null) return; if (v.trim()) vals[k] = v.trim(); }
    if (Object.keys(vals).length) { await api('POST', `/api/posts/${p.id}/numbers`, vals); renderResults(); }
  }); });
}

// ---------------- Settings ----------------
async function renderSettings() {
  const c = state.connections; const log = await api('GET', '/api/log');
  const days = (iso) => (iso ? Math.max(0, Math.round((new Date(iso) - Date.now()) / 86400e3)) : null);
  $('#view').innerHTML = `
    <h1>Settings</h1><p class="sub">Only the Aplyxa Instagram and TikTok. Never your campaign accounts. Sign-ins are kept in this Mac's Keychain.</p>
    <div class="conn">
      <div class="card"><h2>Instagram</h2>
        ${c.instagram.connected ? `<p class="ok">Connected as @${esc(c.instagram.username)} (${esc(c.instagram.accountType || '')})</p><p class="small muted">Sign-in renews itself. About ${days(c.instagram.tokenExpiresAt)} days before the next renewal check.</p><button class="btn danger" id="discIg">Disconnect</button>`
        : `<p class="small muted">Paste the access token from your Meta app's Instagram setup page here, in the app. Never in a chat.</p><input type="password" id="igToken" placeholder="Instagram access token"><div class="row" style="margin-top:10px"><button class="btn gold" id="connIg">Connect</button></div>`}
      </div>
      <div class="card"><h2>TikTok</h2>
        ${c.tiktok.connected ? `<p class="ok">Connected${c.tiktok.username ? ' as @' + esc(c.tiktok.username) : ''}</p><p class="small muted">Permissions: ${esc(c.tiktok.scope || '')}</p><button class="btn danger" id="discTt">Disconnect</button>`
        : `<p class="small muted">From your TikTok developer app. The sign-in opens on TikTok's own page.</p><input type="text" id="ttKey" placeholder="Client key" value="${esc(c.tiktok.clientKey || '')}" style="margin-bottom:8px"><input type="password" id="ttSecret" placeholder="Client secret"><p class="faint small">Redirect address to add in the TikTok app: <code>${esc(c.redirectUri)}</code></p><button class="btn gold" id="connTt">Sign in with TikTok</button>`}
      </div>
      <div class="card"><h2>Temporary upload store</h2><p class="small muted">Instagram can only take a video from a link. The app puts it at a private random link in a Vercel Blob store made only for this, and deletes it right after.</p>
        ${c.blob.connected ? '<p class="ok">Connected</p><button class="btn danger" id="discBlob">Disconnect</button>' : '<input type="password" id="blobToken" placeholder="vercel_blob_rw_..."><div class="row" style="margin-top:10px"><button class="btn gold" id="connBlob">Connect</button></div>'}
      </div>
      <div class="card"><h2>Waitlist numbers</h2><p class="small muted">Daily sign-up counts per source from aplyxa.com. Counts only, never names or emails.</p>
        ${c.waitlist.connected ? `<p class="ok">Connected${c.waitlist.total != null ? ': ' + fmtNum(c.waitlist.total) + ' on the waitlist' : ''}</p><button class="btn danger" id="discWl">Disconnect</button>` : '<input type="password" id="wlToken" placeholder="64-character waitlist key"><div class="row" style="margin-top:10px"><button class="btn gold" id="connWl">Connect</button></div>'}
      </div>
      <div class="card"><h2>Posting switch</h2>
        <p>${state.settings.postingEnabled ? '<b class="ok">Posting is on.</b> Approved posts can go out.' : '<b>Posting is off.</b> Nothing can go out, even approved posts.'}</p>
        ${state.settings.postingEnabled ? '<button class="btn danger" id="postOff">Switch posting off</button>' : '<p class="small muted">To switch it on, type TURN POSTING ON.</p><input type="text" id="postConfirm" placeholder="TURN POSTING ON"><div class="row" style="margin-top:10px"><button class="btn" id="postOn">Switch posting on</button></div>'}
      </div>
    </div>
    <h2 style="margin-top:28px">What the app did</h2>
    <div class="card log">${log.map((l) => `<div>${esc(new Date(l.at).toLocaleString())}  ${esc(l.event)}${l.postId ? '  post ' + esc(l.postId.slice(0, 8)) : ''}${l.error ? '  ' + esc(l.error) : ''}${l.blockers ? '  ' + esc(l.blockers.join(' ')) : ''}</div>`).join('') || 'Nothing yet.'}</div>`;
  const b = (id, fn) => { const el = $('#' + id); if (el) el.onclick = guard(fn); };
  b('connIg', async () => { await api('POST', '/api/connect/instagram', { token: $('#igToken').value }); toast('Instagram connected'); render(); });
  b('connBlob', async () => { await api('POST', '/api/connect/blob', { token: $('#blobToken').value }); toast('Upload store connected'); render(); });
  b('connTt', async () => { const r = await api('POST', '/api/connect/tiktok/start', { clientKey: $('#ttKey').value, clientSecret: $('#ttSecret').value }); if (r.url && !window.pcOpenExternal) window.open(r.url, '_blank'); toast('Finish signing in on TikTok\'s page, then come back.'); });
  b('discIg', async () => { if (confirm('Disconnect Instagram?')) { await api('POST', '/api/disconnect/instagram'); render(); } });
  b('discTt', async () => { if (confirm('Disconnect TikTok?')) { await api('POST', '/api/disconnect/tiktok'); render(); } });
  b('connWl', async () => { await api('POST', '/api/connect/waitlist', { token: $('#wlToken').value }); toast('Waitlist connected'); render(); });
  b('discWl', async () => { await api('POST', '/api/disconnect/waitlist'); render(); });
  b('discBlob', async () => { await api('POST', '/api/disconnect/blob'); render(); });
  b('postOn', async () => { await api('POST', '/api/settings/posting', { enabled: true, confirm: $('#postConfirm').value.trim() }); render(); });
  b('postOff', async () => { await api('POST', '/api/settings/posting', { enabled: false }); render(); });
}

// ---------------- Waitlist ----------------
// Sources keep the same color everywhere, whatever is on screen (colors follow
// the source, never its rank). Checked for color blindness and contrast on the
// app's dark panel. "No link" is gray on purpose: it means no source.
const SOURCES = [
  { key: 'tiktok', label: 'TikTok', color: '#338ced' },
  { key: 'instagram', label: 'Instagram', color: '#e76624' },
  { key: 'youtube', label: 'YouTube', color: '#00a888' },
  { key: 'other', label: 'Other link', color: '#d28e05' },
  { key: 'none', label: 'No link', color: '#8a8a90' },
];
const srcOf = (s) => (['tiktok', 'instagram', 'youtube', 'other'].includes(s) ? s : 'none');
const utcDay = (d) => d.toISOString().slice(0, 10);
let wlRange = 30;

async function renderWaitlist() {
  const w = await api('GET', '/api/waitlist');
  const BIO = ['tiktok', 'instagram'].map((k) => ({ k, url: `aplyxa.com/?from=${k}` }));
  const head = `<div class="row"><div><h1>Waitlist</h1><p class="sub">Sign-ups per day, by where people came from. Counts only, straight from aplyxa.com. Days are in UTC, the way the site counts them.</p></div><div class="spacer"></div>${w.connected ? '<button class="btn" id="wlRefresh">Check now</button>' : ''}</div>`;
  const bio = `<div class="card" style="margin-top:24px"><span class="label">Bio links</span><p class="small muted" style="margin-top:0">Put each one in that account's bio, so sign-ups are counted per platform. A link in a caption is not clickable on either app.</p>
    ${BIO.map((b) => `<div class="row" style="margin-bottom:8px"><span class="chip gold" style="min-width:90px;text-align:center">${b.k === 'tiktok' ? 'TikTok' : 'Instagram'}</span><code style="flex:1">${b.url}</code><button class="btn small" data-copy="https://${b.url}">Copy</button></div>`).join('')}</div>`;

  if (!w.connected) {
    $('#view').innerHTML = `${head}
      <div class="card" style="max-width:640px"><h2>Connect the waitlist</h2>
        <p class="small muted">Paste the 64-character key you saved in Vercel as WAITLIST_STATS_TOKEN. Paste it here only, never in a chat. It is kept in this Mac's Keychain.</p>
        <input type="password" id="wlKey" placeholder="64-character key" autocomplete="off" spellcheck="false">
        <div class="row" style="margin-top:12px"><button class="btn gold" id="wlConnect">Connect</button><span class="faint small">The app checks the key with aplyxa.com before saving it.</span></div></div>${bio}`;
    $('#wlConnect').onclick = guard(async () => {
      const v = $('#wlKey').value.trim();
      $('#wlKey').value = '';
      await api('POST', '/api/connect/waitlist', { token: v });
      toast('Waitlist connected'); renderWaitlist();
    });
    wireCopy(); return;
  }

  // Build the days on screen, newest last, with zero for quiet days.
  const today = new Date();
  const days = [...Array(wlRange)].map((_, i) => utcDay(new Date(today.getTime() - (wlRange - 1 - i) * 86400e3)));
  const grid = Object.fromEntries(days.map((d) => [d, Object.fromEntries(SOURCES.map((s) => [s.key, 0]))]));
  for (const r of w.days) if (grid[r.day]) grid[r.day][srcOf(r.source)] += r.count;
  const dayTotal = (d) => SOURCES.reduce((a, s) => a + grid[d][s.key], 0);
  const sumRange = (n, key) => days.slice(-n).reduce((a, d) => a + (key ? grid[d][key] : dayTotal(d)), 0);
  const week = sumRange(Math.min(7, wlRange)), range = sumRange(wlRange);
  const ranked = SOURCES.filter((s) => s.key !== 'none').map((s) => ({ ...s, n: sumRange(wlRange, s.key) })).sort((a, b) => b.n - a.n);
  const top = ranked[0]?.n ? ranked[0] : null;

  $('#view').innerHTML = `${head}
    <div class="stats">
      <div class="stat"><span class="label">On the waitlist</span><b>${fmtNum(w.total)}</b><span class="small muted">all time</span></div>
      <div class="stat"><span class="label">Last 7 days</span><b>${fmtNum(week)}</b><span class="small muted">new sign-ups</span></div>
      <div class="stat"><span class="label">Last ${wlRange} days</span><b>${fmtNum(range)}</b><span class="small muted">new sign-ups</span></div>
      <div class="stat"><span class="label">Top source, ${wlRange} days</span><b style="font-size:24px">${top ? esc(top.label) : '–'}</b><span class="small muted">${top ? fmtNum(top.n) + ' sign-ups' : 'No link sign-ups yet'}</span></div>
    </div>
    <div class="card">
      <div class="row" style="margin-bottom:10px"><h2 style="margin:0">Sign-ups per day</h2><div class="spacer"></div>
        ${[14, 30, 60].map((n) => `<button class="chip ${wlRange === n ? 'gold' : ''}" data-range="${n}" style="cursor:pointer;background:none">${n} days</button>`).join('')}</div>
      <div class="legend">${SOURCES.map((s) => `<span><i style="background:${s.color}"></i>${s.label}</span>`).join('')}</div>
      <div id="wlChart" style="position:relative"></div>
      <p class="faint small" style="margin:8px 0 0">Checked ${w.checkedAt ? esc(new Date(w.checkedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })) : 'not yet'}. The app checks every 10 minutes while it is open. "No link" is anyone who came without a ?from= link, including everyone from before the links existed.</p>
    </div>
    <h2 style="margin-top:24px">By source</h2>
    <table><thead><tr><th>Source</th><th>Last 7 days</th><th>Last ${wlRange} days</th><th>Share of ${wlRange} days</th></tr></thead><tbody>
      ${SOURCES.map((s) => { const n = sumRange(wlRange, s.key); return `<tr><td><i class="swatch" style="background:${s.color}"></i>${s.label}</td><td class="num">${fmtNum(sumRange(Math.min(7, wlRange), s.key))}</td><td class="num">${fmtNum(n)}</td><td class="num">${range ? Math.round((n / range) * 100) + '%' : '–'}</td></tr>`; }).join('')}
      <tr><td><b>All</b></td><td class="num"><b>${fmtNum(week)}</b></td><td class="num"><b>${fmtNum(range)}</b></td><td></td></tr>
    </tbody></table>${bio}`;

  drawWaitlistChart($('#wlChart'), days, grid, dayTotal);
  $('#wlRefresh').onclick = guard(async () => { await api('POST', '/api/waitlist/refresh'); toast('Waitlist updated'); renderWaitlist(); });
  document.querySelectorAll('[data-range]').forEach((b) => { b.onclick = () => { wlRange = Number(b.dataset.range); renderWaitlist(); }; });
  wireCopy();
}

function wireCopy() {
  document.querySelectorAll('[data-copy]').forEach((b) => { b.onclick = guard(async () => { await navigator.clipboard.writeText(b.dataset.copy); toast('Copied'); }); });
}

// Stacked bars, one per day. Thin bars, 2px gaps between segments, rounded
// top, light grid, whole-number axis. Hover a day for its breakdown.
function drawWaitlistChart(el, days, grid, dayTotal) {
  const W = Math.max(600, el.clientWidth || 900), H = 260, L = 36, R = 8, T = 10, B = 26;
  const max = Math.max(1, ...days.map(dayTotal));
  const step = max <= 5 ? 1 : max <= 10 ? 2 : max <= 25 ? 5 : max <= 50 ? 10 : Math.ceil(max / 5 / 10) * 10;
  const top = Math.ceil(max / step) * step;
  const y = (v) => T + (H - T - B) * (1 - v / top);
  const slot = (W - L - R) / days.length, bw = Math.max(3, Math.min(22, slot * 0.62));
  let svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Waitlist sign-ups per day by source">`;
  for (let v = 0; v <= top; v += step) svg += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="${v === 0 ? '#474747' : '#26262a'}" stroke-width="1"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end" class="tick">${v}</text>`;
  const every = Math.ceil(days.length / 8);
  days.forEach((d, i) => {
    const x = L + slot * i + (slot - bw) / 2;
    let acc = 0;
    const segs = SOURCES.filter((s) => grid[d][s.key] > 0);
    segs.forEach((s, k) => {
      const v = grid[d][s.key];
      const y0 = y(acc), y1 = y(acc + v); acc += v;
      const gap = k < segs.length - 1 ? 2 : 0; // surface gap between stacked pieces
      const h = Math.max(1, y0 - y1 - gap);
      const isTop = k === segs.length - 1, r = Math.min(4, bw / 2, h);
      svg += isTop
        ? `<path d="M${x},${y0} V${y1 + r} Q${x},${y1} ${x + r},${y1} H${x + bw - r} Q${x + bw},${y1} ${x + bw},${y1 + r} V${y0} Z" fill="${s.color}"/>`
        : `<rect x="${x}" y="${y1 + gap}" width="${bw}" height="${h}" fill="${s.color}"/>`;
    });
    if (i % every === 0 || i === days.length - 1) svg += `<text x="${x + bw / 2}" y="${H - 8}" text-anchor="middle" class="tick">${new Date(d + 'T00:00:00Z').toLocaleDateString([], { month: 'short', day: 'numeric', timeZone: 'UTC' })}</text>`;
    svg += `<rect x="${L + slot * i}" y="${T}" width="${slot}" height="${H - T - B}" fill="transparent" data-day="${d}"/>`;
  });
  svg += '</svg><div class="tip" hidden></div>';
  el.innerHTML = svg;
  const tip = el.querySelector('.tip');
  el.querySelectorAll('[data-day]').forEach((h) => {
    h.onmouseenter = () => {
      const d = h.dataset.day; const t = dayTotal(d);
      tip.innerHTML = `<b>${new Date(d + 'T00:00:00Z').toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })}</b><div>${t} sign-up${t === 1 ? '' : 's'}</div>${SOURCES.filter((s) => grid[d][s.key]).map((s) => `<div><i class="swatch" style="background:${s.color}"></i>${s.label}: ${grid[d][s.key]}</div>`).join('')}`;
      tip.hidden = false;
      const bx = Number(h.getAttribute('x')) + Number(h.getAttribute('width')) / 2;
      tip.style.left = Math.min(Math.max(0, bx - 90), W - 190) + 'px'; tip.style.top = '0px';
      h.setAttribute('fill', 'rgba(255,255,255,0.04)');
    };
    h.onmouseleave = () => { tip.hidden = true; h.setAttribute('fill', 'transparent'); };
  });
}

render();
