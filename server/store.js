// Saves the office (who sits where, role prompts, chats, meetings) to data/state.json,
// and the API key settings to .env. Both files are git-ignored.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ROLES, ROLE_ORDER, DEFAULT_LOBBY } from './defaults.js';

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
  const lobby = DEFAULT_LOBBY.map(m => ({ id: newId(), provider: 'openrouter', model: m.model, label: m.label }));
  const roles = {};
  for (const k of ROLE_ORDER) {
    const seat = DEFAULT_LOBBY.findIndex(m => m.role === k);
    roles[k] = { name: ROLES[k].name, job: ROLES[k].job, prompt: ROLES[k].prompt, modelId: lobby[seat]?.id || null, history: [] };
  }
  return { version: 1, roles, lobby, meetings: [] };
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
  clearTimeout(timer);
  timer = setTimeout(() => {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = STATE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, STATE_FILE);
  }, 150);
}

export function resetState() { state = freshState(); save(); return state; }
export const defaultPrompt = k => ROLES[k]?.prompt || '';
export const modelById = id => getState().lobby.find(m => m.id === id);
export const roleOfModel = id => Object.keys(getState().roles).find(k => getState().roles[k].modelId === id) || null;
