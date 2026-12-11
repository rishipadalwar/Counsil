// Saves the office (who sits where, role prompts, chats, meetings) to data/state.json,
// and the API key settings to .env. Both files are git-ignored.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ROLES, ROLE_ORDER, ROLE_PREFS, DEFAULT_LOBBY } from './defaults.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const ENV_FILE = path.join(ROOT, '.env');

export const newId = () => crypto.randomBytes(5).toString('hex');

/* ---------- .env ---------- */
function parseEnv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}
export function loadEnv() {
  if (!fs.existsSync(ENV_FILE)) return;
  const env = parseEnv(fs.readFileSync(ENV_FILE, 'utf8'));
  for (const [k, v] of Object.entries(env)) if (process.env[k] === undefined) process.env[k] = v;
}
export function saveEnv(updates) {
  const current = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, 'utf8') : '';
  const lines = current ? current.split(/\r?\n/) : [];
  for (const [k, v] of Object.entries(updates)) {
    const i = lines.findIndex(l => l.match(new RegExp(`^\\s*${k}\\s*=`)));
    const line = `${k}=${String(v).replace(/[\r\n]/g, '')}`;
    if (i >= 0) lines[i] = line; else lines.push(line);
    process.env[k] = String(v);
  }
  fs.writeFileSync(ENV_FILE, lines.filter((l, i, a) => l || i < a.length - 1).join('\n') + '\n', { mode: 0o600 });
}

/* ---------- state ---------- */
function freshState() {
  // The starting team runs on OpenRouter. Local Ollama models join the lobby when installed.
  const lobby = DEFAULT_LOBBY.map(m => ({ id: newId(), provider: 'openrouter', model: m.model, label: m.label }));
  const roles = {};
  for (const k of ROLE_ORDER) {
    const seat = DEFAULT_LOBBY.findIndex(m => m.role === k);
    roles[k] = { name: ROLES[k].name, job: ROLES[k].job, prompt: ROLES[k].prompt, modelId: lobby[seat]?.id || null, history: [] };
  }
  return { version: 3, createdAt: Date.now(), roles, lobby, meetings: [], seenOllama: [] };
}

// Keeps the office in step with the models installed in Ollama:
// new installs join the lobby, and empty desks (or desks whose local model was deleted) get the best local match.
export function syncOllama(installed) {
  const s = getState();
  if (!installed.length) return false;
  let changed = false;
  s.seenOllama ||= [];
  const names = installed.map(m => m.model);
  const best = k => {
    for (const p of ROLE_PREFS[k] || []) { const n = names.find(x => x.startsWith(p)); if (n) return n; }
    return names[0];
  };
  for (const k of ROLE_ORDER) {
    const cur = s.lobby.find(m => m.id === s.roles[k].modelId);
    const gone = cur && cur.provider === 'ollama' && !names.includes(cur.model);
    if (cur && !gone) continue;
    const model = best(k);
    // Reuse a waiting robot running that model, or hire a new one.
    const seated = new Set(ROLE_ORDER.map(r => s.roles[r].modelId));
    let entry = s.lobby.find(m => m.provider === 'ollama' && m.model === model && !seated.has(m.id));
    if (!entry) { entry = { id: newId(), provider: 'ollama', model, label: model }; s.lobby.push(entry); }
    s.roles[k].modelId = entry.id;
    changed = true;
  }
  for (const n of names) {
    if (s.seenOllama.includes(n)) continue;
    s.seenOllama.push(n);
    if (!s.lobby.some(m => m.provider === 'ollama' && m.model === n)) s.lobby.push({ id: newId(), provider: 'ollama', model: n, label: n });
    changed = true;
  }
  if (changed) save();
  return changed;
}

let state;
export function getState() {
  if (state) return state;
  try {
    state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    // Fill in any role added in a later version.
    for (const k of ROLE_ORDER) if (!state.roles[k]) state.roles[k] = { ...ROLES[k], modelId: null, history: [] };
  } catch {
    state = freshState();
    save();
  }
  return state;
}

let timer = null;
export function save() {
  if (state) state.savedAt = Date.now();
  clearTimeout(timer);
  timer = setTimeout(() => {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = STATE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, STATE_FILE);
  }, 150);
}

// Replaces the whole office with a backup (used to restore from the browser after a hosted server restarts).
export function importState(obj) {
  if (!obj || typeof obj !== 'object' || !obj.roles || !Array.isArray(obj.lobby) || !Array.isArray(obj.meetings)) throw new Error('That backup looks broken.');
  for (const k of ROLE_ORDER) if (!obj.roles[k] || !Array.isArray(obj.roles[k].history)) throw new Error('That backup looks broken.');
  state = obj; state.seenOllama ||= []; save();
  return state;
}

export function resetState() { state = freshState(); save(); return state; }
export const defaultPrompt = k => ROLES[k]?.prompt || '';
export const modelById = id => getState().lobby.find(m => m.id === id);
export const roleOfModel = id => Object.keys(getState().roles).find(k => getState().roles[k].modelId === id) || null;
