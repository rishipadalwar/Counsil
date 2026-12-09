// Each robot is painted in its maker's colour, so you can tell models apart at a glance.
const BRANDS = {
  anthropic: '#d97757', openai: '#10a37f', google: '#3b82f6', deepseek: '#1f3fae', qwen: '#e14d8a',
  moonshotai: '#59606e', mistralai: '#f2b100', 'x-ai': '#2b2b33', 'meta-llama': '#a855f7', meta: '#a855f7',
  'z-ai': '#0ea5a4', minimax: '#ef4444', nvidia: '#76b900', cohere: '#d18ee2', amazon: '#ff9900', microsoft: '#00a4ef',
};
function hashColor(s) {
  let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `hsl(${h % 360} 65% 55%)`;
}
export function colorFor(m) {
  const maker = m.provider === 'ollama' ? m.model.split(/[:/]/)[0].replace(/[\d.]+$/, '') : m.model.split('/')[0];
  const hex = BRANDS[maker] || (m.provider === 'ollama' && { llama: '#a855f7', qwen: '#e14d8a', gemma: '#14b8c4', phi: '#7cc414', mistral: '#f2b100', deepseek: '#1f3fae' }[maker]) || hashColor(m.model);
  if (hex.startsWith('#')) return hex;
  // three.js wants something it can parse: turn hsl() into hex.
  const c = document.createElement('canvas').getContext('2d'); c.fillStyle = hex; return c.fillStyle;
}
