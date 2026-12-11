// Counsil front end: side panels (cabin chat, meeting room, lobby, settings) wired to the 3D office.
import { Office } from './office.js';
import { colorFor } from './colors.js';
import { md, esc } from './md.js';

const $ = s => document.querySelector(s);
const panel = $('#panel');

let S = null;            // state from the server
let cur = null;          // open panel: role key | 'meet' | 'lobby' | 'settings'
const pending = {};      // role key -> { text, from, abort }
let meetRun = null;      // live meeting { meeting, turns, live, abort }
let viewMeeting = null;  // id of a past meeting being viewed
let catalog = null, catQuery = '', catSrc = 'openrouter', catFree = false;
let status = null;

/* ---------- api ---------- */
// Where the API lives: same place as this page, or your Render server when the page is on Vercel (see config.js).
const BASE = (window.COUNSIL_API || '').replace(/\/+$/, '');
const headers = json => { const h = json ? { 'content-type': 'application/json' } : {}; const t = localStorage.getItem('counsil-token'); if (t) h.authorization = `Bearer ${t}`; return h; };
function checkLock(res) { if (res.status === 401) { showLock(); throw new Error('Locked. Enter the password.'); } }
async function api(method, url, body) {
  const res = await fetch(BASE + url, { method, headers: headers(!!body), body: body ? JSON.stringify(body) : undefined });
  checkLock(res);
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || res.statusText);
  return j;
}
async function stream(url, body, onEvent, signal) {
  const res = await fetch(BASE + url, { method: 'POST', headers: headers(true), body: JSON.stringify(body), signal });
  checkLock(res);
  if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || res.statusText); }
  const reader = res.body.getReader(), dec = new TextDecoder(); let buf = '';
  while (true) {
    const { value, done } = await reader.read(); if (done) break;
    buf += dec.decode(value, { stream: true }); let i;
    while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim()) onEvent(JSON.parse(line)); }
  }
}
function toast(t, err) { const e = $('#toast'); e.textContent = t; e.classList.toggle('err', !!err); e.classList.add('on'); clearTimeout(toast.h); toast.h = setTimeout(() => e.classList.remove('on'), err ? 5000 : 2800); }
const modelById = id => S.lobby.find(m => m.id === id);
const roleName = k => S?.roles[k]?.name || k;
const seatedRole = id => S.roleOrder.find(k => S.roles[k].modelId === id);
const dotFor = m => `<span class="dot" style="--c:${colorFor(m)}"></span>`;
const shortLine = t => { const s = t.replace(/```[\s\S]*?```/g, '[code]').replace(/[#*_`>]/g, '').replace(/\s+/g, ' ').trim(); const m = s.match(/^.{20,140}?[.!?](\s|$)/); return m ? m[0].trim() : s.slice(0, 120) + (s.length > 120 ? '…' : ''); };
const price = m => m.inPrice === 0 && m.outPrice === 0 ? '<span class="pill free">free</span>' : `$${fmt(m.inPrice)} in · $${fmt(m.outPrice)} out <small>/1M</small>`;
const fmt = n => n >= 10 ? n.toFixed(0) : n >= 1 ? n.toFixed(2).replace(/\.?0+$/, '') : n.toFixed(3).replace(/\.?0+$/, '');

/* ---------- office ---------- */
const office = new Office($('#stage'), $('#labels'), {
  onRoom: k => open(k),
  onDrop: (k, id) => assign(k, id),
  roomTitle: k => roleName(k),
});
const dark = matchMedia('(prefers-color-scheme: dark)');
office.setDark(dark.matches); dark.addEventListener('change', () => office.setDark(dark.matches));

async function refreshState(s) { S = s || await api('GET', '/api/state'); office.setRoster(S.roles, S.lobby); backupSoon(); }

/* ---------- backup ----------
   A free Render server forgets everything when it goes to sleep. So online, the browser keeps a copy of the office
   and hands it back when it finds the server starting fresh. */
function backupSoon() {
  if (!S?.settings?.hosted) return;
  clearTimeout(backupSoon.t);
  backupSoon.t = setTimeout(async () => {
    try { const full = await api('GET', '/api/export'); localStorage.setItem('counsil-backup', JSON.stringify(full)); } catch {}
  }, 1500);
}
async function restoreIfNeeded() {
  if (!S.settings.hosted) return;
  let b; try { b = JSON.parse(localStorage.getItem('counsil-backup') || 'null'); } catch { return; }
  if (!b || b.createdAt === S.createdAt) return;
  const untouched = !S.meetings.length && S.roleOrder.every(k => !S.roles[k].history.length);
  if (!untouched) return;
  try { await refreshState(await api('POST', '/api/import', { state: b })); toast('Restored your office from this browser'); } catch {}
}

/* ---------- password lock (online only) ---------- */
function showLock(msg) {
  const el = $('#lock'); el.hidden = false;
  $('#lockmsg').textContent = msg || '';
  setTimeout(() => $('#lockpw').focus(), 50);
}
$('#lockform').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    const res = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: $('#lockpw').value }) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) return showLock(j.error || 'Could not sign in.');
    localStorage.setItem('counsil-token', j.token);
    location.reload();
  } catch (err) { showLock(`Can't reach the server. If it was asleep, wait a minute and try again. (${err.message})`); }
});

async function assign(k, id) {
  if (meetRun) return toast('Wait for the meeting to finish first.', true);
  if (pending[k]) return toast(`${roleName(k)} is mid-reply. Try again in a moment.`, true);
  const m = modelById(id); if (!m) return;
  if (S.roles[k].modelId === id) return;
  try {
    await refreshState(await api('POST', '/api/assign', { role: k, modelId: id }));
    toast(`${m.label} is taking over the ${roleName(k)} desk`);
    render();
  } catch (e) { toast(e.message, true); }
}

/* ---------- panel ---------- */
function open(k) { cur = k; viewMeeting = null; render(!!S.roles[k] || k === 'meet'); if (k === 'lobby') loadCatalog(); }
function close() { cur = null; panel.hidden = true; inset(); }
const inset = () => office.setInset(panel.hidden || innerWidth < 700 ? 0 : panel.offsetWidth + 12);
addEventListener('resize', () => inset());

function render(scrollDown) {
  if (!cur || !S) return;
  // Keep what the user was typing, and where they were scrolled.
  const ta = panel.querySelector('textarea[data-keep]'), keep = ta ? { name: ta.dataset.keep, v: ta.value, f: document.activeElement === ta } : null;
  const pb = panel.querySelector('.pb'), nearBottom = pb && pb.scrollHeight - pb.scrollTop - pb.clientHeight < 80, top = pb?.scrollTop;
  const searchFocus = document.activeElement?.id === 'catq';
  const openDetails = [...panel.querySelectorAll('details[open]')].map(d => d.dataset.id);
  const rp = panel.querySelector('#rp'), rpVal = rp && rp.value, rpFocus = rp && document.activeElement === rp, sameView = render.last === cur;

  let h = '';
  if (S.roles[cur]) h = cabinView(cur);
  else if (cur === 'meet') h = meetView();
  else if (cur === 'task') h = taskView();
  else if (cur === 'lobby') h = lobbyView();
  else if (cur === 'settings') h = settingsView();
  panel.innerHTML = h; panel.hidden = false; inset();
  if (sameView) {
    openDetails.forEach(id => { const d = panel.querySelector(`details[data-id="${id}"]`); if (d) d.open = true; });
    const r2 = panel.querySelector('#rp'); if (r2 && rp && !render.skipPrompt && rpVal !== render.lastPrompt) { r2.value = rpVal; if (rpFocus) r2.focus(); }
  }
  render.last = cur; render.skipPrompt = false; render.lastPrompt = S.roles[cur]?.prompt;

  if (keep) { const t = panel.querySelector(`textarea[data-keep="${keep.name}"]`); if (t) { t.value = keep.v; if (keep.f) { t.focus(); t.setSelectionRange(t.value.length, t.value.length); } } }
  if (searchFocus) { const q = $('#catq'); if (q) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); } }
  const nb = panel.querySelector('.pb');
  if (nb) nb.scrollTop = scrollDown || nearBottom ? nb.scrollHeight : top;
}

function head(kicker, title, sub = '') { return `<div class="ph"><button class="x" data-act="close" aria-label="Close">×</button><p class="kick">${kicker}</p><h2>${esc(title)}</h2>${sub}</div>`; }

function cabinView(k) {
  const r = S.roles[k], m = modelById(r.modelId), p = pending[k];
  const others = S.roleOrder.filter(x => x !== k);
  const free = S.lobby.filter(x => x.id !== r.modelId);
  const who = m
    ? `<div class="who">${dotFor(m)}<b>${esc(m.label)}</b><span class="src">${esc(m.provider === 'ollama' ? 'Ollama · local' : m.model)}</span><span class="st">${p ? 'working…' : 'ready'}</span></div>`
    : `<div class="who"><b>Empty desk</b><span class="src">Pick a model below</span></div>`;
  const msgs = r.history.map(x => msgHtml(k, x, others)).join('');
  const live = p ? `<div class="m"><b>${esc(r.name)} · ${esc(m?.label || '')}</b><div class="md">${p.text ? md(p.text) : '<span class="dots">thinking<b>.</b><b>.</b><b>.</b></span>'}</div></div>` : '';
  const empty = !r.history.length && !p ? `<p class="hint">No messages yet. ${esc(r.job)}</p>` : '';
  return `${head('Cabin', r.name, who)}
  <div class="pb">
    <details data-id="swap" style="margin-top:0"><summary>Swap the model at this desk</summary>
      <div class="chips" style="margin-top:8px">${free.map(x => { const s = seatedRole(x.id); return `<button class="chip" draggable="true" data-model="${x.id}" data-act="assign">${dotFor(x)}${esc(x.label)}${s ? ` <small class="src">(${esc(roleName(s))})</small>` : ''}</button>`; }).join('')}</div>
      <p class="hint">Click one, or drag its card onto any cabin in the office. Picking someone from another desk swaps the two. Hire more in the <a href="#" data-act="open" data-k="lobby">lobby</a>.</p>
    </details>
    <details data-id="prompt" style="margin-top:8px"><summary>Role instructions</summary>
      <p class="hint">This is the system prompt every model at this desk gets.</p>
      <textarea id="rp" rows="7">${esc(r.prompt)}</textarea>
      <div class="row" style="margin-top:6px"><button class="b sm pri" data-act="saveprompt">Save</button><button class="b sm ghost" data-act="resetprompt">Back to default</button></div>
    </details>
    <div class="log" style="margin-top:14px">${empty}${msgs}${live}</div>
    ${r.history.length ? `<p style="text-align:center"><button class="b sm warn" data-act="clear">Clear this chat</button></p>` : ''}
  </div>
  <div class="pf"><form class="send" data-act="send"><textarea data-keep="chat-${k}" rows="2" placeholder="${m ? `Message the ${esc(r.name)}…` : 'Seat a model first'}" aria-label="Message" ${m ? '' : 'disabled'}></textarea>
  ${p ? `<button class="b ghost" type="button" data-act="stop">Stop</button>` : `<button class="b pri" ${m ? '' : 'disabled'}>Send</button>`}</form>
  <p class="hint" style="margin-top:6px">Enter sends · Shift+Enter for a new line</p></div>`;
}
function msgHtml(k, x, others) {
  if (x.role === 'user') {
    const hand = x.from && x.from !== 'You';
    return `<div class="m ${hand ? 'hand' : 'me'}"><b>${esc(hand ? `Handoff from ${x.from}` : 'You')}</b><div class="md">${md(x.content)}</div></div>`;
  }
  return `<div class="m"><b>${esc(roleName(k))} · ${esc(x.model || '')}</b><div class="md">${md(x.content)}</div>
    <div class="acts"><select class="b sm ghost" data-act="forward" data-msg="${x.id}" aria-label="Hand this to a teammate" style="width:auto;padding:0 8px"><option value="">Hand to…</option>${others.map(o => `<option value="${o}">${esc(roleName(o))}</option>`).join('')}</select>
    <button class="b sm ghost" data-act="copy" data-msg="${x.id}">Copy</button></div></div>`;
}

function meetView() {
  const past = S.meetings.slice().reverse();
  if (viewMeeting) {
    const m = S.meetings.find(x => x.id === viewMeeting);
    if (m) return `${head('Meeting room · past meeting', m.topic, `<p class="kick">${new Date(m.ts).toLocaleString()}</p>`)}
      <div class="pb"><div class="log">${m.turns.map(turnHtml).join('')}</div></div>
      <div class="pf row"><button class="b ghost" data-act="backmeet">Back</button><button class="b warn" data-act="delmeet" data-id="${m.id}">Delete</button></div>`;
  }
  if (meetRun) {
    const mt = meetRun.meeting;
    return `${head('Meeting room · in progress', mt.topic)}
      <div class="pb"><div class="log">${meetRun.turns.map(turnHtml).join('')}${meetRun.live ? turnHtml(meetRun.live, true) : ''}</div></div>
      <div class="pf"><button class="b ghost" data-act="stopmeet">Stop the meeting</button></div>`;
  }
  const invite = S.roleOrder.filter(k => k !== 'pm');
  const chosen = meetView.chosen || (meetView.chosen = new Set(invite.filter(k => S.roles[k].modelId)));
  return `${head('Room', 'Meeting room', `<p class="hint" style="margin:0">The PM chairs. Each attendee sees what the others said, then the PM writes the decision and action items.</p>`)}
  <div class="pb">
    <label class="f" for="topic">What should they discuss?</label>
    <textarea id="topic" data-keep="topic" rows="3" placeholder="e.g. Plan a habit tracker app: what goes in version 1?"></textarea>
    <label class="f">Who's invited</label>
    <div class="chips">${pmChip()}${invite.map(k => { const m = modelById(S.roles[k].modelId); return `<button class="chip ${chosen.has(k) && m ? 'on' : ''}" data-act="toggle" data-k="${k}" ${m ? '' : 'disabled title="Empty desk"'}>${m ? dotFor(m) : ''}${esc(roleName(k))}${m ? ` <small class="src">${esc(m.label)}</small>` : ''}</button>`; }).join('')}</div>
    <label class="f" for="rounds">Rounds of discussion</label>
    <select id="rounds" style="width:auto">${[1, 2, 3].map(n => `<option ${n === (meetView.rounds || 1) ? 'selected' : ''}>${n}</option>`).join('')}</select>
    <p class="hint">Each round, every attendee speaks once. More rounds means more back and forth, and more cost.</p>
    ${past.length ? `<h3>Past meetings</h3><ul class="ml">${past.map(m => `<li><a href="#" data-act="viewmeet" data-id="${m.id}">${esc(m.topic.slice(0, 70))}</a><span class="meta">${new Date(m.ts).toLocaleDateString()}${m.stopped ? ' · stopped' : ''}</span></li>`).join('')}</ul>
      <p class="hint">Every role sees the latest meeting's notes when you chat with them.</p>` : ''}
  </div>
  <div class="pf"><button class="b pri" data-act="startmeet" ${S.roles.pm.modelId ? '' : 'disabled'}>Start the meeting</button>${S.roles.pm.modelId ? '' : '<p class="hint">Seat a model at the PM desk first.</p>'}</div>`;
}
function pmChip() { const m = modelById(S.roles.pm.modelId); return `<span class="chip on" style="cursor:default">${m ? dotFor(m) : ''}PM <small class="src">chair</small></span>`; }
function turnHtml(t, live) {
  const label = `${esc(t.name)} · ${esc(t.model)}${t.kind === 'open' ? ' · opening' : t.kind === 'summary' ? ' · decision' : ''}`;
  if (t.error) return `<div class="m err"><b>Problem</b>${esc(t.error)}</div>`;
  return `<div class="m ${t.kind === 'summary' ? 'sum' : ''}"><b>${label}</b><div class="md">${t.content ? md(t.content) : live ? '<span class="dots">thinking<b>.</b><b>.</b><b>.</b></span>' : ''}</div></div>`;
}

function lobbyView() {
  const rows = S.lobby.map(m => { const s = seatedRole(m.id); return `<li>${dotFor(m)}<span class="chip" draggable="true" data-model="${m.id}" style="border:0;padding:0;min-height:0">${esc(m.label)}</span>
    <span class="meta">${s ? esc(roleName(s)) + ' desk' : 'waiting'} · ${m.provider === 'ollama' ? 'local' : 'OpenRouter'}</span>${s ? '' : `<button class="b sm ghost" data-act="fire" data-id="${m.id}" title="Remove from the lobby">Let go</button>`}</li>`; }).join('');
  const tabs = `<div class="row" style="margin-bottom:8px"><button class="chip ${catSrc === 'openrouter' ? 'on' : ''}" data-act="src" data-src="openrouter">Cloud (OpenRouter)</button><button class="chip ${catSrc === 'ollama' ? 'on' : ''}" data-act="src" data-src="ollama">On this PC (Ollama)</button></div>`;
  let list = '';
  if (!catalog) list = `<p class="hint">Loading models…</p>`;
  else if (catSrc === 'ollama') list = ollamaHire();
  else {
    let src = catalog.openrouter;
    if (catFree) src = src.filter(m => m.inPrice === 0 && m.outPrice === 0);
    const q = catQuery.toLowerCase().split(/\s+/).filter(Boolean);
    if (q.length) src = src.filter(m => q.every(w => (m.model + ' ' + m.label).toLowerCase().includes(w)));
    const shown = src.slice(0, 60);
    list = `${S.settings.hasKey ? '' : `<p class="hint">Add your OpenRouter key in <a href="#" data-act="open" data-k="settings">Settings</a> first. You can hire models now, but they'll only reply once the key is in.</p>`}
      <div class="row"><input type="search" id="catq" placeholder="Search, e.g. claude, gemini flash, gpt" value="${esc(catQuery)}" style="flex:1"></div>
      <label class="row hint" style="margin:8px 0"><input type="checkbox" id="catfree" ${catFree ? 'checked' : ''}> Free models only</label>
      ${catalog.openrouterError ? `<p class="hint no">${esc(catalog.openrouterError)}</p>` : `<ul class="ml">${shown.map(m => `<li>${dotFor(m)}<span><b>${esc(m.label)}</b><br><span class="src">${esc(m.model)}</span></span><span class="meta">${price(m)}</span><button class="b sm" data-act="hire" data-p="${m.provider}" data-m="${esc(m.model)}" data-l="${esc(m.label)}">Hire</button></li>`).join('') || '<li class="hint">No matches.</li>'}</ul>
        ${src.length > shown.length ? `<p class="hint">Showing 60 of ${src.length}. Search to narrow it down.</p>` : ''}`}
      <p class="hint">Prices are per million tokens. A typical reply is around a thousand tokens, so most replies cost a fraction of a cent.</p>`;
  }
  return `${head('Room', 'Model lobby', `<p class="hint" style="margin:0">Everyone you've hired. Drag a name onto a cabin in the office to seat them there.</p>`)}
  <div class="pb">
    <ul class="ml">${rows || '<li class="hint">Nobody yet. Hire a model below.</li>'}</ul>
    <h3>Hire a model</h3>
    ${tabs}${list}
  </div>`;
}
function ollamaHire() {
  if (!catalog.ollamaOnline) return `<p>Ollama isn't running, so local models can't be used yet.</p>
    <ol class="hint" style="padding-left:1.2em"><li>Install it by running this in a terminal:<br><code>curl -fsSL https://ollama.com/install.sh | sh</code></li><li>If it's installed but stopped, start it with <code>ollama serve</code>.</li><li>Then <a href="#" data-act="recheck">check again</a>.</li></ol>`;
  const have = new Set(catalog.ollama.map(m => m.model));
  const gb = b => b ? (b / 1e9).toFixed(1) + ' GB' : '';
  const installed = catalog.ollama.map(m => `<li>${dotFor(m)}<b>${esc(m.model)}</b><span class="meta">${gb(m.size)}</span><button class="b sm ghost" data-act="hire" data-p="ollama" data-m="${esc(m.model)}" data-l="${esc(m.model)}" title="Add another robot running this model">Hire another</button></li>`).join('');
  const sugg = catalog.suggested.filter(x => !have.has(x.model) && !have.has(x.model + ':latest'));
  const pull = pulling ? `<div class="m" style="max-width:100%"><b>Downloading ${esc(pulling.model)}</b>${esc(pulling.status || '')}${pulling.pct != null ? ` · ${pulling.pct}%` : ''}
      <div style="height:8px;border-radius:4px;background:var(--card);margin-top:6px"><div style="height:8px;border-radius:4px;background:var(--acc);width:${pulling.pct || 0}%"></div></div>
      <div class="acts"><button class="b sm ghost" data-act="cancelpull">Cancel</button></div></div>` : '';
  return `${installed ? `<p class="hint" style="margin-top:0">Installed on this PC. Each one is already in the lobby; "Hire another" adds a second robot running the same model.</p><ul class="ml">${installed}</ul>` : '<p class="hint">No models downloaded yet.</p>'}
    <h3>Download a model</h3>${pull}
    <ul class="ml">${sugg.map(x => `<li><span><b>${esc(x.model)}</b><br><span class="src">${esc(x.note)}</span></span><span class="meta">${esc(x.size)}</span><button class="b sm" data-act="pull" data-m="${esc(x.model)}" ${pulling ? 'disabled' : ''}>Download</button></li>`).join('')}</ul>
    <div class="row" style="margin-top:8px"><input type="text" id="pullname" placeholder="Any name from ollama.com/library, e.g. llama3.2:3b" style="flex:1"><button class="b sm" data-act="pull" ${pulling ? 'disabled' : ''}>Download</button></div>
    <p class="hint">Local models are free and private. Each one sits on your disk, and the 7 to 8B ones need about 8 GB of memory while they talk.</p>`;
}

function settingsView() {
  const st = S.settings;
  const keyLine = st.hasKey ? `<span class="ok">Key saved</span> <span class="src">(${esc(st.keyHint)})</span>` : `<span class="no">No key yet</span>`;
  const usage = status?.key ? `<p class="hint">Spent so far on this key: $${(status.key.usage || 0).toFixed(2)}${status.key.limit ? ` of a $${status.key.limit} limit` : ''}.</p>` : '';
  const ol = status ? (status.ollamaOnline ? `<span class="ok">running, ${status.ollamaModels} model${status.ollamaModels === 1 ? '' : 's'}</span>` : '<span class="src">not running</span>') : '';
  if (st.hosted) return `${head('Setup', 'Settings')}
  <div class="pb">
    <p>This is the online copy of Counsil, running on Render.</p>
    <label class="f">OpenRouter API key · ${st.hasKey ? `<span class="ok">set</span> <span class="src">(${esc(st.keyHint)})</span>` : '<span class="no">missing</span>'}</label>
    ${usage}
    <p class="hint">Online, the key lives in Render: open your service → <b>Environment</b> → <code>OPENROUTER_API_KEY</code>. The password is <code>APP_PASSWORD</code> in the same place.</p>
    <p class="hint">Your office is backed up in this browser, because the free Render server forgets everything when it sleeps. Chats you have on another device or browser are separate.</p>
    <div class="row" style="margin-top:12px"><button class="b ghost" data-act="signout">Lock this browser</button></div>
    <h3>Start over</h3>
    <p class="hint">Puts the default team back and deletes all chats and meetings.</p>
    <button class="b warn" data-act="reset">Reset the office</button>
  </div>`;
  return `${head('Setup', 'Settings')}
  <div class="pb">
    ${st.hasKey ? '' : `<p>Counsil needs an <b>OpenRouter</b> key to talk to models. One key reaches Claude, GPT, Gemini, DeepSeek and hundreds more, and you pay per use.</p>
      <ol class="hint" style="padding-left:1.2em"><li>Sign in at <a href="https://openrouter.ai/keys" target="_blank" rel="noopener">openrouter.ai/keys</a>.</li><li>Add a few dollars of credit under Credits. Models marked "free" work without credit, but they're rate-limited.</li><li>Create a key and paste it below. Paste it only here, never in a chat.</li></ol>`}
    <label class="f" for="orkey">OpenRouter API key · ${keyLine}</label>
    <input type="password" id="orkey" autocomplete="off" placeholder="${st.hasKey ? 'Paste a new key to replace it' : 'sk-or-…'}">
    ${usage}
    <p class="hint">It's saved in the <code>.env</code> file in your Counsil folder, which git ignores, so it won't be pushed to GitHub. The page itself never sees it.</p>
    <h3>Local models (optional) · Ollama ${ol}</h3>
    <p class="hint" style="margin-top:0">If you install <a href="https://ollama.com" target="_blank" rel="noopener">Ollama</a>, models on your own PC show up in the lobby too: free and unlimited, but slower without a strong graphics card.</p>
    <label class="f" for="olurl">Ollama address</label>
    <input type="text" id="olurl" value="${esc(st.ollamaUrl)}">
    <div class="row" style="margin-top:12px"><button class="b pri" data-act="savesettings">Save</button></div>
    <h3>Start over</h3>
    <p class="hint">Puts the default team back and deletes all chats and meetings. Your key stays.</p>
    <button class="b warn" data-act="reset">Reset the office</button>
  </div>`;
}

/* ---------- downloads ---------- */
let pulling = null;
async function pullModel(model) {
  if (pulling || !model) return;
  const ctl = new AbortController();
  pulling = { model, status: 'starting', pct: null, abort: ctl };
  render();
  let last = 0;
  try {
    await stream('/api/ollama/pull', { model }, ev => {
      if (ev.type === 'progress') {
        pulling.status = ev.status;
        pulling.pct = ev.total ? Math.floor(ev.completed / ev.total * 100) : null;
        if (cur === 'lobby' && performance.now() - last > 400) { last = performance.now(); render(); }
      } else if (ev.type === 'done') { refreshState(ev.state); toast(`${model} is ready and waiting in the lobby`); }
      else if (ev.type === 'error') throw new Error(ev.message);
    }, ctl.signal);
  } catch (e) { if (e.name !== 'AbortError') toast(e.message, true); }
  pulling = null; catalog = null; await loadCatalog(); render();
}

/* ---------- chat ---------- */
async function sendChat(k, text, from) {
  if (pending[k]) return toast(`${roleName(k)} is still replying.`, true);
  const r = S.roles[k];
  const ctl = new AbortController();
  pending[k] = { text: '', abort: ctl };
  r.history.push({ id: 'tmp', role: 'user', content: text, from: from || 'You' });
  office.setWorking(k, 'thinking');
  if (cur === k) render(true);
  try {
    await stream(`/api/chat/${k}`, { message: text, from }, ev => {
      if (ev.type === 'start') { const i = r.history.findIndex(x => x.id === 'tmp'); if (i >= 0) r.history[i] = ev.userMsg; }
      else if (ev.type === 'delta') { pending[k].text += ev.text; office.setWorking(k, 'typing'); office.live(k, pending[k].text); if (cur === k) render(); }
      else if (ev.type === 'done') { r.history.push(ev.reply); office.live(k, ''); office.say(k, shortLine(ev.reply.content), 5); }
      else if (ev.type === 'error') throw new Error(ev.message);
    }, ctl.signal);
  } catch (e) {
    if (e.name !== 'AbortError') {
      toast(e.message, true);
      r.history = r.history.filter(x => x.id !== 'tmp');
      r.history.push({ id: 'err' + Date.now(), role: 'assistant', content: `⚠️ ${e.message}`, model: 'error' });
      office.say(k, 'Something went wrong…', 3);
    } else if (pending[k].text) r.history.push({ id: 'cut' + Date.now(), role: 'assistant', content: pending[k].text + '\n\n*(stopped)*', model: modelById(r.modelId)?.label });
  }
  delete pending[k]; office.setWorking(k, null); office.live(k, ''); backupSoon();
  if (cur === k) render(true);
}

function forward(fromKey, msgId, toKey) {
  const msg = S.roles[fromKey].history.find(x => x.id === msgId); if (!msg) return;
  office.visit(fromKey, toKey, `Over to you, ${roleName(toKey)}!`);
  toast(`${roleName(fromKey)} handed that to ${roleName(toKey)}`);
  setTimeout(() => sendChat(toKey, msg.content, roleName(fromKey)), 1200);
  open(toKey);
}

/* ---------- meeting ---------- */
async function startMeeting() {
  const topic = $('#topic')?.value.trim();
  if (!topic) return toast('Give the meeting a topic first.', true);
  const attendees = [...meetView.chosen].filter(k => S.roles[k].modelId);
  if (!attendees.length) return toast('Invite at least one person besides the PM.', true);
  const busy = ['pm', ...attendees].find(k => pending[k]);
  if (busy) return toast(`${roleName(busy)} is mid-reply. Try again in a moment.`, true);
  meetView.rounds = Number($('#rounds').value);
  const ctl = new AbortController();
  meetRun = { meeting: { topic }, turns: [], live: null, abort: ctl };
  render(true);
  office.setMeetingSign(topic, 'In progress · PM chairs');
  await office.startMeeting(['pm', ...attendees]);
  try {
    await stream('/api/meeting', { topic, attendees, rounds: meetView.rounds }, ev => {
      if (ev.type === 'turn') { meetRun.live = { key: ev.key, name: ev.name, model: ev.model, kind: ev.kind, content: '' }; office.setWorking(ev.key, 'thinking'); }
      else if (ev.type === 'delta') { meetRun.live.content += ev.text; office.setWorking(meetRun.live.key, 'typing'); office.live(meetRun.live.key, meetRun.live.content); }
      else if (ev.type === 'turn-end') { const t = meetRun.live; meetRun.turns.push(t); meetRun.live = null; office.setWorking(t.key, null); office.live(t.key, ''); office.say(t.key, shortLine(t.content), 4); }
      else if (ev.type === 'error') meetRun.turns.push({ error: ev.message });
      else if (ev.type === 'done' && ev.meeting.turns.length) S.meetings.push(ev.meeting);
      if (cur === 'meet') render();
    }, ctl.signal);
  } catch (e) { if (e.name !== 'AbortError') toast(e.message, true); }
  const last = meetRun;
  meetRun = null;
  for (const k of S.roleOrder) { office.setWorking(k, null); office.live(k, ''); }
  office.endMeeting(); backupSoon();
  office.setMeetingSign(topic, 'Last meeting · notes shared with the team');
  const saved = S.meetings.at(-1);
  if (saved && saved.topic === topic) viewMeeting = saved.id;
  else if (last?.turns.some(t => t.error)) toast(last.turns.find(t => t.error).error, true);
  if (cur === 'meet') render(true);
}

/* ---------- tasks: you give a task, the PM assigns it, everyone works, a meeting refines it ---------- */
let taskRun = null;      // live task
let viewTask = null;     // id of a past task being viewed
let taskImage = null;    // data URL of the attached image (downscaled)
const PHASES = { look: 'Looking at your image', plan: 'The PM is splitting up the work', work: 'Everyone is working on their part', meeting: 'Review meeting: debating and refining', final: 'The PM is writing your final answer' };

function taskView() {
  if (taskRun) return liveTaskView();
  if (viewTask) {
    const t = (S.tasks || []).find(x => x.id === viewTask);
    if (t) return `${head('Task', t.text.slice(0, 80) + (t.text.length > 80 ? '…' : ''), `<p class="kick">${new Date(t.ts).toLocaleString()}${t.status !== 'done' ? ' · stopped' : ''}</p>`)}
      <div class="pb">${taskBody(t)}</div>
      <div class="pf row"><button class="b ghost" data-act="backtask">Back</button>${t.final ? '<button class="b" data-act="copyfinal">Copy the answer</button>' : ''}<button class="b warn" data-act="deltask" data-id="${t.id}">Delete</button></div>`;
  }
  const past = (S.tasks || []).slice().reverse();
  const team = S.roleOrder.filter(k => k !== 'pm' && S.roles[k].modelId);
  return `${head('Task', 'Give the team a task', `<p class="hint" style="margin:0">The PM splits it up and assigns the parts. Everyone works on theirs, then they meet to debate and refine, and the PM hands you the final answer.</p>`)}
  <div class="pb">
    <label class="f" for="tasktext">What do you need?</label>
    <textarea id="tasktext" data-keep="task" rows="5" placeholder="e.g. Plan and write a landing page for my bakery. Or attach a screenshot and ask what's wrong with it."></textarea>
    <div class="row" style="margin-top:8px">
      <label class="b sm ghost" style="display:inline-flex;align-items:center;cursor:pointer">📎 Attach an image<input type="file" id="taskimg" accept="image/*" hidden></label>
      <span class="hint" style="margin:0">or paste one into the box</span>
    </div>
    ${taskImage ? `<div class="row" style="margin-top:8px"><img src="${taskImage}" alt="Attached image" style="max-height:120px;max-width:100%;border-radius:10px;border:2px solid var(--line)"><button class="b sm ghost" data-act="rmimg">Remove</button></div>` : ''}
    <label class="f" for="taskrounds">Debate rounds in the meeting</label>
    <select id="taskrounds" style="width:auto">${[1, 2].map(n => `<option ${n === (taskView.rounds || 1) ? 'selected' : ''}>${n}</option>`).join('')}</select>
    <p class="hint">Team on this task: ${['pm', ...team].map(k => esc(roleName(k))).join(', ')}. The PM decides who actually gets a part.</p>
    ${past.length ? `<h3>Past tasks</h3><ul class="ml">${past.map(t => `<li><a href="#" data-act="viewtask" data-id="${t.id}">${esc(t.text.slice(0, 70))}</a><span class="meta">${new Date(t.ts).toLocaleDateString()}${t.status !== 'done' ? ' · stopped' : ''}</span></li>`).join('')}</ul>` : ''}
  </div>
  <div class="pf"><button class="b pri" data-act="starttask" ${S.roles.pm.modelId ? '' : 'disabled'}>Hand it to the team</button></div>`;
}

function taskBody(t, live) {
  let h = '';
  if (t.imageNote) h += `<details><summary>What the team saw in your image</summary><div class="md">${md(t.imageNote)}</div></details>`;
  if (t.plan) h += `<h3>The PM's plan</h3>${t.plan.goal ? `<p class="hint" style="margin-top:0">${esc(t.plan.goal)}</p>` : ''}<ul class="ml">${t.plan.assignments.map(a => `<li><span><b>${esc(roleName(a.role))}</b><br><span class="src">${esc(a.task)}</span></span></li>`).join('')}</ul>`;
  const work = live ? Object.values(live.work) : t.work;
  if (work.length) h += `<h3>Their work</h3>` + work.map(w => `<details data-id="w-${w.key}" ${live && !w.done ? 'open' : ''}><summary>${esc(roleName(w.key))} · <span class="src">${esc(w.model)}</span> ${w.error ? '<span class="no">· couldn\'t finish</span>' : live && !w.done ? '<span class="dots">working<b>.</b><b>.</b><b>.</b></span>' : ''}</summary>
      <p class="hint">${esc(w.assignment)}</p>${w.error ? `<p class="no">${esc(w.error)}</p>` : `<div class="md">${w.content ? md(w.content) : ''}</div>`}</details>`).join('');
  const turns = (t.turns || []).filter(x => x.kind !== 'final');
  const liveTurn = live?.turn && live.turn.kind !== 'final' ? live.turn : null;
  if (turns.length || liveTurn) h += `<h3>The meeting</h3><div class="log">${turns.map(x => turnHtml(x)).join('')}${liveTurn ? turnHtml(liveTurn, true) : ''}</div>`;
  const final = t.final || (live?.turn?.kind === 'final' ? live.turn.content : '');
  if (final || live?.turn?.kind === 'final') h += `<h3>Final answer</h3><div class="m sum" style="max-width:100%"><b>PM · for you</b><div class="md">${final ? md(final) : '<span class="dots">writing<b>.</b><b>.</b><b>.</b></span>'}</div></div>`;
  if (t.error) h += `<div class="m err" style="margin-top:10px"><b>Problem</b>${esc(t.error)}</div>`;
  return h;
}

function liveTaskView() {
  const r = taskRun;
  return `${head('Task · in progress', r.text.slice(0, 80) + (r.text.length > 80 ? '…' : ''), `<p class="kick">${esc(PHASES[r.phase] || 'Starting…')}</p>`)}
    <div class="pb">${r.note ? `<p class="hint no">${esc(r.note)}</p>` : ''}${taskBody(r, r)}</div>
    <div class="pf"><button class="b ghost" data-act="stoptask">Stop</button></div>`;
}

async function attachImage(file) {
  if (!file || !file.type.startsWith('image/')) return toast('That file is not an image.', true);
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    taskImage = c.toDataURL('image/jpeg', .85);
    render();
  } catch { toast("Couldn't read that image.", true); }
}

let taskRenderT = 0;
function renderTaskSoon() { if (cur !== 'task') return; if (performance.now() - taskRenderT > 300) { taskRenderT = performance.now(); render(); } else { clearTimeout(renderTaskSoon.t); renderTaskSoon.t = setTimeout(renderTaskSoon, 320); } }

async function startTask() {
  const text = $('#tasktext')?.value.trim() || '';
  if (!text && !taskImage) return toast('Describe the task first.', true);
  if (meetRun || taskRun) return toast('The team is busy. Wait for the current job to finish.', true);
  const busy = S.roleOrder.find(k => pending[k]);
  if (busy) return toast(`${roleName(busy)} is mid-reply. Try again in a moment.`, true);
  taskView.rounds = Number($('#taskrounds')?.value) || 1;
  const ctl = new AbortController();
  taskRun = { text: text || '(image)', phase: null, plan: null, work: {}, turns: [], turn: null, final: '', abort: ctl, imageNote: '' };
  const r = taskRun;
  const image = taskImage;
  $('#tasktext').value = ''; taskImage = null;
  render(true);
  const pm = 'pm';
  try {
    await stream('/api/task', { text, image, rounds: taskView.rounds }, ev => {
      if (ev.type === 'phase') {
        r.phase = ev.phase;
        if (ev.phase === 'plan') office.say(pm, 'Let me split this up…', 3);
        if (ev.phase === 'meeting') { office.setMeetingSign(r.text, 'Task review · PM chairs'); office.startMeeting(ev.attendees); }
      } else if (ev.type === 'note') r.note = ev.text;
      else if (ev.type === 'work-start') {
        if (ev.kind === 'work') r.work[ev.key] = { key: ev.key, model: ev.model, assignment: ev.assignment, content: '', done: false };
        r.liveKey = ev.key; r.liveKind = ev.kind; r.buf = r.buf || {}; r.buf[ev.key] = '';
        office.setWorking(ev.key, 'thinking');
      } else if (ev.type === 'delta') {
        const k = ev.key;
        if (r.turn && r.turn.key === k) { r.turn.content += ev.text; office.live(k, r.turn.content); }
        else if (r.work[k] && !r.work[k].done) { r.work[k].content += ev.text; office.live(k, r.work[k].content); }
        else { r.buf[k] = (r.buf[k] || '') + ev.text; } // planning JSON / image notes: robots just "type"
        office.setWorking(k, 'typing');
      } else if (ev.type === 'work-end') {
        office.setWorking(ev.key, null); office.live(ev.key, '');
        if (ev.kind === 'work') { Object.assign(r.work[ev.key], { done: true, content: ev.content, error: ev.error }); office.say(ev.key, ev.error ? 'I got stuck on this one…' : 'My part is done!', 3); }
        if (ev.kind === 'look') { r.imageNote = ev.content; office.say(ev.key, 'I described the image for everyone.', 3); }
      } else if (ev.type === 'plan') {
        r.plan = ev.plan;
        office.say(pm, `Assigned ${ev.plan.assignments.length} part${ev.plan.assignments.length === 1 ? '' : 's'}. Go!`, 4);
      } else if (ev.type === 'turn') { r.turn = { key: ev.key, name: ev.name, model: ev.model, kind: ev.kind, content: '' }; office.setWorking(ev.key, 'thinking'); }
      else if (ev.type === 'turn-end') {
        const t = r.turn; r.turn = null; office.setWorking(t.key, null); office.live(t.key, '');
        if (t.kind === 'final') r.final = t.content; else r.turns.push(t);
        office.say(t.key, t.kind === 'final' ? 'Here is your answer!' : shortLine(t.content), 4);
      } else if (ev.type === 'error') r.error = ev.message;
      else if (ev.type === 'done') { (S.tasks ||= []).push(ev.task); if (ev.task.turns.length) refreshState().catch(() => {}); viewTask = ev.task.id; }
      renderTaskSoon();
    }, ctl.signal);
  } catch (e) { if (e.name !== 'AbortError') { toast(e.message, true); r.error = e.message; } }
  taskRun = null;
  for (const k of S.roleOrder) { office.setWorking(k, null); office.live(k, ''); }
  office.endMeeting(); backupSoon();
  if (!viewTask && r.error) { toast(r.error, true); }
  if (cur === 'task') render(true);
  if (viewTask && cur !== 'task') toast('Your task is done. Open "New task" to read the answer.');
}

/* ---------- events ---------- */
panel.addEventListener('click', async e => {
  const t = e.target.closest('[data-act]'); if (!t || t.tagName === 'SELECT' || t.tagName === 'FORM') return;
  const act = t.dataset.act;
  if (t.tagName === 'A') e.preventDefault();
  try {
    if (act === 'close') close();
    else if (act === 'open') open(t.dataset.k);
    else if (act === 'assign') assign(cur, t.dataset.model);
    else if (act === 'stop') pending[cur]?.abort.abort();
    else if (act === 'copy') { const m = S.roles[cur].history.find(x => x.id === t.dataset.msg); await navigator.clipboard.writeText(m.content); toast('Copied'); }
    else if (act === 'clear') { if (confirm(`Clear the whole ${roleName(cur)} chat?`)) { await refreshState(await api('DELETE', `/api/roles/${cur}/history`)); render(); } }
    else if (act === 'saveprompt') { await refreshState(await api('PATCH', `/api/roles/${cur}`, { prompt: $('#rp').value })); toast('Instructions saved'); render.skipPrompt = true; render(); }
    else if (act === 'resetprompt') { await refreshState(await api('PATCH', `/api/roles/${cur}`, { prompt: S.roles[cur].defaultPrompt })); toast('Back to the default instructions'); render.skipPrompt = true; render(); }
    else if (act === 'toggle') { const c = meetView.chosen; c.has(t.dataset.k) ? c.delete(t.dataset.k) : c.add(t.dataset.k); render(); }
    else if (act === 'startmeet') startMeeting();
    else if (act === 'starttask') startTask();
    else if (act === 'stoptask') taskRun?.abort.abort();
    else if (act === 'viewtask') { viewTask = t.dataset.id; render(); }
    else if (act === 'backtask') { viewTask = null; render(); }
    else if (act === 'rmimg') { taskImage = null; render(); }
    else if (act === 'copyfinal') { const tk = (S.tasks || []).find(x => x.id === viewTask); await navigator.clipboard.writeText(tk?.final || ''); toast('Answer copied'); }
    else if (act === 'deltask') { if (confirm('Delete this task?')) { await refreshState(await api('DELETE', `/api/tasks/${t.dataset.id}`)); viewTask = null; render(); } }
    else if (act === 'stopmeet') meetRun?.abort.abort();
    else if (act === 'viewmeet') { viewMeeting = t.dataset.id; render(true); }
    else if (act === 'backmeet') { viewMeeting = null; render(); }
    else if (act === 'delmeet') { if (confirm('Delete this meeting?')) { await refreshState(await api('DELETE', `/api/meetings/${t.dataset.id}`)); viewMeeting = null; render(); } }
    else if (act === 'hire') { const r = await api('POST', '/api/lobby', { provider: t.dataset.p, model: t.dataset.m, label: t.dataset.l }); await refreshState(r.state); toast(`${r.entry.label} joined the lobby`); render(); }
    else if (act === 'src') { catSrc = t.dataset.src; render(); }
    else if (act === 'pull') pullModel(t.dataset.m || $('#pullname')?.value.trim());
    else if (act === 'cancelpull') pulling?.abort.abort();
    else if (act === 'recheck') { catalog = null; render(); await loadCatalog(); await refreshState(); render(); }
    else if (act === 'fire') { await refreshState(await api('DELETE', `/api/lobby/${t.dataset.id}`)); render(); }
    else if (act === 'savesettings') {
      t.disabled = true; t.textContent = 'Checking…';
      const s = await api('POST', '/api/settings', { openrouterKey: $('#orkey').value, ollamaUrl: $('#olurl').value }).finally(() => { t.disabled = false; t.textContent = 'Save'; });
      S.settings = s; toast('Settings saved'); status = await api('GET', '/api/status').catch(() => null); catalog = null; render();
    }
    else if (act === 'signout') { localStorage.removeItem('counsil-token'); location.reload(); }
    else if (act === 'reset') { if (confirm('Reset the office? This deletes all chats and meetings.')) { await refreshState(await api('POST', '/api/reset')); toast('Fresh office'); render(); } }
  } catch (err) { toast(err.message, true); }
});
panel.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'taskimg') { attachImage(t.files[0]); return; }
  if (t.id === 'taskrounds') { taskView.rounds = Number(t.value); return; }
  if (t.dataset.act === 'forward' && t.value) forward(cur, t.dataset.msg, t.value);
  else if (t.id === 'catfree') { catFree = t.checked; render(); }
  else if (t.id === 'rounds') meetView.rounds = Number(t.value);
});
panel.addEventListener('input', e => { if (e.target.id === 'catq') { catQuery = e.target.value; clearTimeout(render.q); render.q = setTimeout(render, 150); } });
panel.addEventListener('submit', e => {
  e.preventDefault();
  const ta = e.target.querySelector('textarea'), v = ta?.value.trim();
  if (!v || !S.roles[cur]) return;
  ta.value = ''; sendChat(cur, v);
});
panel.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && e.target.matches('form.send textarea')) { e.preventDefault(); e.target.form.requestSubmit(); }
});
panel.addEventListener('dragstart', e => { const id = e.target.dataset?.model; if (id) { e.dataTransfer.setData('text/x-model', id); e.dataTransfer.effectAllowed = 'move'; } });
// Copy buttons on code blocks.
panel.addEventListener('click', e => { const b = e.target.closest('.cp'); if (b) { navigator.clipboard.writeText(b.nextElementSibling.textContent); toast('Code copied'); } });
addEventListener('keydown', e => { if (e.key === 'Escape') close(); });

$('#meetBtn').onclick = () => open('meet');
$('#taskBtn').onclick = () => { if (!taskRun) viewTask = null; open('task'); };
panel.addEventListener('paste', e => { if (e.target.id !== 'tasktext') return; const f = [...(e.clipboardData?.files || [])].find(f => f.type.startsWith('image/')); if (f) { e.preventDefault(); attachImage(f); } });
$('#lobbyBtn').onclick = () => { open('lobby'); loadCatalog(); };
$('#setBtn').onclick = async () => { open('settings'); status = await api('GET', '/api/status').catch(() => null); if (cur === 'settings') render(); };
$('#camBtn').onclick = () => office.home();
let paused = office.paused; const pb = $('#pauseBtn'); pb.textContent = paused ? 'Play' : 'Pause';
pb.onclick = () => { paused = !paused; office.setPaused(paused); pb.textContent = paused ? 'Play' : 'Pause'; };

async function loadCatalog() {
  if (catalog) return;
  try { catalog = await api('GET', '/api/catalog'); } catch (e) { catalog = { openrouter: [], ollama: [], openrouterError: e.message }; }
  if (cur === 'lobby') render();
}

/* ---------- boot ---------- */
try {
  $('#load').textContent = 'Waking up the office… (online, this can take up to a minute)';
  const auth = await fetch(BASE + '/api/auth', { headers: headers() }).then(r => r.json());
  if (auth.locked && !auth.ok) { $('#load').remove(); showLock(); throw null; }
  await refreshState();
  await restoreIfNeeded();
  $('#load').remove();
  const last = S.meetings.at(-1);
  if (last) office.setMeetingSign(last.topic, 'Last meeting · notes shared with the team');
  // First run: no key yet, so show where to add one.
  if (!S.settings.hasKey && !S.settings.hosted) { open('settings'); status = await api('GET', '/api/status').catch(() => null); render(); }
  // Models pulled in a terminal show up when you come back to the tab.
  addEventListener('focus', async () => { if (meetRun || Object.keys(pending).length) return; const n = S.lobby.length; await refreshState().catch(() => {}); if (S.lobby.length !== n && cur) { catalog = null; loadCatalog(); render(); } });
} catch (e) {
  if (e) $('#load').textContent = `Couldn't reach the Counsil server. ${BASE ? 'If it was asleep, reload in a minute.' : 'Is "npm start" still running?'} (${e.message})`;
}
