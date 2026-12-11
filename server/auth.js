// Password lock for when Counsil runs on the internet (Render).
// Set APP_PASSWORD on the server. The browser trades the password for a token and sends it with every API call.
// On your own PC, with no APP_PASSWORD set, there is no lock.
import crypto from 'node:crypto';

export const HOSTED = !!process.env.RENDER || process.env.HOSTED === '1';
const password = () => process.env.APP_PASSWORD || '';
export const lockOn = () => !!password() || HOSTED;

const tokenFor = pw => crypto.createHmac('sha256', pw).update('counsil-session-v1').digest('hex');

export function isAuthed(req) {
  if (!lockOn()) return true;
  if (!password()) return false; // hosted without a password: stay locked
  const m = (req.headers.authorization || '').match(/^Bearer ([a-f0-9]{64})$/);
  if (!m) return false;
  const a = Buffer.from(m[1]), b = Buffer.from(tokenFor(password()));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Slow down password guessing: 5 wrong tries per address, then a 15 minute wait.
const fails = new Map();
export function login(req, given) {
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const f = fails.get(ip);
  if (f && f.n >= 5 && Date.now() - f.at < 15 * 60 * 1000) return { error: 'Too many wrong passwords. Wait 15 minutes and try again.', code: 429 };
  if (!password()) return { error: 'This server has no APP_PASSWORD set yet. Add one in Render → Environment, then redeploy.', code: 503 };
  const a = Buffer.from(String(given || '')), b = Buffer.from(password());
  if (a.length === b.length && crypto.timingSafeEqual(a, b)) { fails.delete(ip); return { token: tokenFor(password()) }; }
  fails.set(ip, { n: (f && Date.now() - f.at < 15 * 60 * 1000 ? f.n : 0) + 1, at: Date.now() });
  return { error: 'Wrong password.', code: 401 };
}

// Which other websites (your Vercel page) may call this API.
export function allowedOrigin(origin, host) {
  if (!origin) return true;
  let o; try { o = new URL(origin); } catch { return false; }
  if (o.host === host) return true;
  const list = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean);
  return list.includes(o.origin);
}
