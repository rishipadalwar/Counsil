// Vercel build step: point the page at your Render server.
// Set COUNSIL_API_URL in Vercel → Project → Settings → Environment Variables, e.g. https://counsil.onrender.com
import fs from 'node:fs';
const url = (process.env.COUNSIL_API_URL || '').trim().replace(/\/+$/, '');
if (!/^https:\/\/[^\s'"]+$/.test(url)) {
  console.error('Set COUNSIL_API_URL to your Render address, like https://counsil.onrender.com');
  process.exit(1);
}
fs.writeFileSync('public/config.js', `window.COUNSIL_API = ${JSON.stringify(url)};\n`);
console.log(`Counsil page will talk to ${url}`);
