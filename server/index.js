// Counsil: a tiny local server. Serves the 3D office and relays chats to OpenRouter or Ollama.
// On your PC it only listens on this computer (127.0.0.1). Online (Render) it is locked with APP_PASSWORD.
// Either way, your OpenRouter key never leaves the server.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, loadEnv, saveEnv, getState, save, newId, modelById, roleOfModel, defaultPrompt, resetState, syncOllama, importState } from './store.js';
import { checkTask, runTask } from './task.js';
import { HOSTED, lockOn, isAuthed, login, allowedOrigin } from './auth.js';
import { streamChat, openrouterCatalog, ollamaCatalog, hasKey, ollamaUrl, checkKey, notReady, ollamaPull } from './llm.js';
import { ROLE_ORDER, SUGGESTED_OLLAMA } from './defaults.js';

// Pick up newly installed Ollama models and seat them at empty desks.
async function sync() {
  if (HOSTED && !process.env.OLLAMA_URL) return { online: false, list: [] }; // no local models on a web server
  const ol = await ollamaCatalog(); syncOllama(ol.list); return ol;
}

loadEnv();
const PORT = Number(process.env.PORT) || 4747;
const HOST = process.env.HOST || (HOSTED ? '0.0.0.0' : '127.0.0.1');
const PUBLIC = path.join(ROOT, 'public');
const THREE = path.join(ROOT, 'node_modules', 'three');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

/* ---------- helpers ---------- */
const send = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const fail = (res, code, message) => send(res, code, { error: message });
async function readBody(req, limit = 2e6) {
  let raw = '';
  for await (const c of req) { raw += c; if (raw.length > limit) throw new Error('Request too large. If you attached an image, try a smaller one.'); }
  return raw ? JSON.parse(raw) : {};
}
function serveFile(res, base, rel) {
  const file = path.normalize(path.join(base, rel));
  if (!file.startsWith(base)) return fail(res, 403, 'Forbidden');
  fs.readFile(file, (err, data) => {
    if (err) return fail(res, 404, 'Not found');
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  });
}
// Streams newline-delimited JSON events to the browser.
function openStream(req, res) {
  res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' });
  const ctl = new AbortController();
  res.on('close', () => { if (!res.writableFinished) ctl.abort(); });
  return { emit: ev => { if (!res.writableEnded) res.write(JSON.stringify(ev) + '\n'); }, end: () => res.end(), signal: ctl.signal };
}

function publicState() {
  const s = getState();
  return {
    roles: Object.fromEntries(ROLE_ORDER.map(k => [k, { ...s.roles[k], defaultPrompt: defaultPrompt(k), history: s.roles[k].history.slice(-60) }])),
    roleOrder: ROLE_ORDER,
    lobby: s.lobby,
    meetings: s.meetings.slice(-20).map(m => ({ ...m })),
    tasks: (s.tasks || []).slice(-20),
    createdAt: s.createdAt, savedAt: s.savedAt,
    settings: settingsInfo(),
  };
}
function settingsInfo() {
  const k = (process.env.OPENROUTER_API_KEY || '').trim();
  return { hasKey: hasKey(), keyHint: k ? `…${k.slice(-4)}` : '', ollamaUrl: ollamaUrl(), hosted: HOSTED };
}

/* ---------- prompts ---------- */
function teamLine(exceptKey) {
  const s = getState();
  return ROLE_ORDER.filter(k => k !== exceptKey).map(k => `${s.roles[k].name} (${modelById(s.roles[k].modelId)?.label || 'empty desk'})`).join(', ');
}
function latestNotes() {
  const m = getState().meetings.filter(x => x.summary).at(-1);
  return m ? `\n\nNotes from the team's latest meeting (topic: "${m.topic}"):\n${m.summary}` : '';
}
function systemFor(key) {
  const r = getState().roles[key];
  return `${r.prompt}\n\nYou work in "Counsil", a small office of AI colleagues, each a different AI model. Your role: ${r.name}. Your teammates: ${teamLine(key)}. The person messaging you is the human who runs the office. Keep replies focused and reasonably short unless asked for depth. Use Markdown for lists and code.${latestNotes()}`;
}

/* ---------- 1:1 chat ---------- */
async function chat(req, res, key) {
  const s = getState();
  const role = s.roles[key];
  if (!role) return fail(res, 404, 'No such role');
  const { message, from } = await readBody(req);
  if (!message?.trim()) return fail(res, 400, 'Empty message');
  const model = modelById(role.modelId);
  if (!model) return fail(res, 400, `Nobody is at the ${role.name} desk. Drag a model from the lobby onto it.`);
  if (notReady(model)) return fail(res, 400, notReady(model));

  const userMsg = { id: newId(), role: 'user', content: message.trim(), from: from || 'You', ts: Date.now() };
  role.history.push(userMsg);
  save();
  const stream = openStream(req, res);
  stream.emit({ type: 'start', model: model.label, modelId: model.id, userMsg });
  const messages = [{ role: 'system', content: systemFor(key) },
    ...role.history.slice(-30).map(m => ({ role: m.role, content: m.role === 'user' && m.from && m.from !== 'You' ? `[${m.from}] ${m.content}` : m.content }))];
  try {
    const text = await streamChat(model, messages, t => stream.emit({ type: 'delta', text: t }), stream.signal);
    const reply = { id: newId(), role: 'assistant', content: text, model: model.label, ts: Date.now() };
    role.history.push(reply);
    save();
    stream.emit({ type: 'done', reply });
  } catch (e) {
    // Don't keep a question that never got an answer.
    role.history = role.history.filter(m => m !== userMsg);
    save();
    if (!stream.signal.aborted) stream.emit({ type: 'error', message: e.message });
  }
  stream.end();
}

/* ---------- meeting ---------- */
function transcriptText(turns) {
  return turns.map(t => `${t.name}: ${t.content}`).join('\n\n');
}
async function meeting(req, res) {
  const s = getState();
  const body = await readBody(req);
  const topic = String(body.topic || '').trim();
  if (!topic) return fail(res, 400, 'Give the meeting a topic.');
  const rounds = Math.max(1, Math.min(3, Number(body.rounds) || 1));
  const attendees = ROLE_ORDER.filter(k => k !== 'pm' && (body.attendees || []).includes(k) && s.roles[k].modelId);
  if (!s.roles.pm.modelId) return fail(res, 400, 'The PM chairs meetings, so the PM desk needs a model first.');
  if (!attendees.length) return fail(res, 400, 'Invite at least one person besides the PM.');
  for (const k of ['pm', ...attendees]) { const why = notReady(modelById(s.roles[k].modelId)); if (why) return fail(res, 400, why); }

  const m = { id: newId(), topic, attendees: ['pm', ...attendees], rounds, turns: [], summary: '', ts: Date.now() };
  const stream = openStream(req, res);
  stream.emit({ type: 'meeting', meeting: m });
  const names = m.attendees.map(k => s.roles[k].name).join(', ');

  async function speak(key, kind, instruction) {
    const role = s.roles[key];
    const model = modelById(role.modelId);
    const turn = { key, name: role.name, model: model.label, kind, content: '' };
    stream.emit({ type: 'turn', key, name: role.name, model: model.label, kind });
    const sys = `${role.prompt}\n\nYou are in a meeting at "Counsil", an office of AI colleagues. Attendees: ${names}. The PM chairs. The topic, set by the human who runs the office: "${topic}". You speak as the ${role.name}.${latestNotes()}`;
    const user = `${m.turns.length ? `Meeting so far:\n\n${transcriptText(m.turns)}\n\n---\n\n` : ''}${instruction}`;
    turn.content = await streamChat(model, [{ role: 'system', content: sys }, { role: 'user', content: user }], t => stream.emit({ type: 'delta', text: t }), stream.signal);
    m.turns.push(turn);
    stream.emit({ type: 'turn-end', key, content: turn.content });
    return turn.content;
  }

  try {
    await speak('pm', 'open', `Open the meeting in 2 to 4 sentences: frame the topic and say what you need from each attendee. Do not answer the question yourself yet.`);
    for (let r = 1; r <= rounds; r++) {
      for (const k of attendees) {
        if (stream.signal.aborted) throw new Error('stopped');
        await speak(k, 'speech', r === 1
          ? `Your turn. Give your take from your role, in at most 120 words. Build on or challenge what others said; don't repeat them.`
          : `Round ${r}. React to the discussion in at most 90 words: agree, push back, or add what is missing. If you have nothing new, say so in one line.`);
      }
    }
    const summary = await speak('pm', 'summary', `Close the meeting. Write the outcome in Markdown with exactly these sections:\n**Decision** (1 to 3 sentences)\n**Action items** (bullets, each starting with the owner's role in bold)\n**Open questions** (bullets, or "None")`);
    m.summary = summary;
  } catch (e) {
    if (!stream.signal.aborted && e.message !== 'stopped') stream.emit({ type: 'error', message: e.message });
    m.stopped = true;
  }
  if (m.turns.length) { s.meetings.push(m); s.meetings = s.meetings.slice(-50); save(); }
  stream.emit({ type: 'done', meeting: m });
  stream.end();
}

/* ---------- routes ---------- */
async function api(req, res, url) {
  const s = getState();
  const p = url.pathname;
  const M = req.method;

  if (p === '/api/state' && M === 'GET') { const ol = await sync(); return send(res, 200, { ...publicState(), ollamaOnline: ol.online }); }

  if (p === '/api/settings' && M === 'POST') {
    const { openrouterKey, ollamaUrl: ou } = await readBody(req);
    if (HOSTED) return fail(res, 400, 'Online, settings live on Render: change OPENROUTER_API_KEY under your service → Environment.');
    const updates = {};
    if (typeof openrouterKey === 'string' && openrouterKey.trim()) {
      const key = openrouterKey.trim();
      if (!/^[\x21-\x7e]{10,300}$/.test(key)) return fail(res, 400, "That doesn't look like an API key.");
      try { await checkKey(key); } catch (e) { return fail(res, 400, e.message); }
      updates.OPENROUTER_API_KEY = key;
    }
    if (typeof ou === 'string' && ou.trim()) {
      if (!/^https?:\/\/[^\s]+$/.test(ou.trim())) return fail(res, 400, 'Ollama address should look like http://localhost:11434');
      updates.OLLAMA_URL = ou.trim();
    }
    if (Object.keys(updates).length) saveEnv(updates);
    return send(res, 200, settingsInfo());
  }

  if (p === '/api/export' && M === 'GET') return send(res, 200, getState());
  if (p === '/api/import' && M === 'POST') {
    try { importState((await readBody(req)).state); } catch (e) { return fail(res, 400, e.message); }
    return send(res, 200, publicState());
  }

  if (p === '/api/status' && M === 'GET') {
    const ol = await sync();
    let credits = null;
    if (hasKey()) { try { credits = await checkKey(process.env.OPENROUTER_API_KEY.trim()); } catch {} }
    return send(res, 200, { ...settingsInfo(), ollamaOnline: ol.online, ollamaModels: ol.list.length, key: credits && { usage: credits.usage, limit: credits.limit, freeTier: credits.is_free_tier } });
  }

  if (p === '/api/catalog' && M === 'GET') {
    const [or, ol] = await Promise.all([openrouterCatalog().catch(e => ({ error: e.message })), sync()]);
    return send(res, 200, { openrouter: Array.isArray(or) ? or : [], openrouterError: or.error, ollama: ol.list, ollamaOnline: ol.online, suggested: SUGGESTED_OLLAMA, state: publicState() });
  }

  if (p === '/api/lobby' && M === 'POST') {
    const { provider, model, label } = await readBody(req);
    if (!['openrouter', 'ollama'].includes(provider) || !model) return fail(res, 400, 'Pick a model to hire.');
    if (s.lobby.length >= 18) return fail(res, 400, 'The lobby is full (18 models). Let someone go first.');
    const entry = { id: newId(), provider, model: String(model), label: String(label || model).slice(0, 40) };
    s.lobby.push(entry); save();
    return send(res, 200, { entry, state: publicState() });
  }

  let m;
  if ((m = p.match(/^\/api\/lobby\/(\w+)$/)) && M === 'DELETE') {
    if (roleOfModel(m[1])) return fail(res, 400, 'That model is at a desk. Swap it out first.');
    s.lobby = s.lobby.filter(x => x.id !== m[1]); save();
    return send(res, 200, publicState());
  }

  if (p === '/api/assign' && M === 'POST') {
    const { role, modelId } = await readBody(req);
    if (!s.roles[role]) return fail(res, 404, 'No such role');
    if (modelId && !modelById(modelId)) return fail(res, 404, 'No such model');
    const other = modelId && roleOfModel(modelId);
    if (other && other !== role) s.roles[other].modelId = s.roles[role].modelId; // trade desks
    s.roles[role].modelId = modelId || null;
    save();
    return send(res, 200, publicState());
  }

  if ((m = p.match(/^\/api\/roles\/(\w+)$/)) && M === 'PATCH') {
    const r = s.roles[m[1]];
    if (!r) return fail(res, 404, 'No such role');
    const { prompt, name } = await readBody(req);
    if (typeof prompt === 'string') r.prompt = prompt.trim() || defaultPrompt(m[1]);
    if (typeof name === 'string' && name.trim()) r.name = name.trim().slice(0, 24);
    save();
    return send(res, 200, publicState());
  }

  if ((m = p.match(/^\/api\/roles\/(\w+)\/history$/)) && M === 'DELETE') {
    if (!s.roles[m[1]]) return fail(res, 404, 'No such role');
    s.roles[m[1]].history = []; save();
    return send(res, 200, publicState());
  }

  if ((m = p.match(/^\/api\/chat\/(\w+)$/)) && M === 'POST') return chat(req, res, m[1]);
  if (p === '/api/meeting' && M === 'POST') return meeting(req, res);

  if (p === '/api/task' && M === 'POST') {
    const body = await readBody(req, 12e6);
    const why = checkTask(body);
    if (why) return fail(res, 400, why);
    const stream = openStream(req, res);
    await runTask(body, stream, latestNotes);
    return stream.end();
  }
  if ((m = p.match(/^\/api\/tasks\/(\w+)$/)) && M === 'DELETE') {
    s.tasks = (s.tasks || []).filter(x => x.id !== m[1]); save();
    return send(res, 200, publicState());
  }

  if (p === '/api/ollama/pull' && M === 'POST') {
    const { model } = await readBody(req);
    if (!/^[\w.\-/:]{1,100}$/.test(model || '')) return fail(res, 400, 'That doesn\'t look like an Ollama model name.');
    const stream = openStream(req, res);
    try {
      await ollamaPull(model, p => stream.emit({ type: 'progress', status: p.status, completed: p.completed, total: p.total }), stream.signal);
      await sync();
      stream.emit({ type: 'done', state: publicState() });
    } catch (e) { if (!stream.signal.aborted) stream.emit({ type: 'error', message: e.message }); }
    return stream.end();
  }

  if ((m = p.match(/^\/api\/meetings\/(\w+)$/)) && M === 'DELETE') {
    s.meetings = s.meetings.filter(x => x.id !== m[1]); save();
    return send(res, 200, publicState());
  }

  if (p === '/api/reset' && M === 'POST') { resetState(); return send(res, 200, publicState()); }

  return fail(res, 404, 'Unknown API route');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname.startsWith('/api/')) {
      // Only this app's own page (or your Vercel page, listed in ALLOWED_ORIGINS) may call the API.
      const origin = req.headers.origin;
      if (!allowedOrigin(origin, req.headers.host)) return fail(res, 403, 'Cross-site request blocked');
      if (origin) {
        res.setHeader('access-control-allow-origin', origin);
        res.setHeader('vary', 'Origin');
        res.setHeader('access-control-allow-headers', 'content-type, authorization');
        res.setHeader('access-control-allow-methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      }
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
      if (url.pathname === '/api/health') return send(res, 200, { ok: true });
      if (url.pathname === '/api/auth' && req.method === 'GET') return send(res, 200, { locked: lockOn(), ok: isAuthed(req) });
      if (url.pathname === '/api/login' && req.method === 'POST') {
        const r = login(req, (await readBody(req)).password);
        return r.token ? send(res, 200, { token: r.token }) : fail(res, r.code, r.error);
      }
      if (!isAuthed(req)) return fail(res, 401, 'Locked. Enter the password.');
      return await api(req, res, url);
    }
    if (url.pathname.startsWith('/vendor/three/')) return serveFile(res, THREE, url.pathname.slice('/vendor/three/'.length));
    return serveFile(res, PUBLIC, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname));
  } catch (e) {
    console.error(e);
    if (!res.headersSent) fail(res, 500, e.message);
    else res.end();
  }
});

server.listen(PORT, HOST, () => {
  getState();
  console.log(HOSTED ? `\n  Counsil is running online on port ${PORT}${process.env.APP_PASSWORD ? '' : ' (LOCKED: set APP_PASSWORD to use it)'}\n` : `\n  Counsil is open at http://localhost:${PORT}\n`);
  sync().then(ol => console.log(ol.online
    ? `  Ollama is running with ${ol.list.length} model${ol.list.length === 1 ? '' : 's'}.\n`
    : ''));
  if (!hasKey()) console.log('  No OpenRouter key yet: paste one in the app\'s Settings panel.\n');
});
