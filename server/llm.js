// Talks to OpenRouter (one key, hundreds of models) and to a local Ollama server.
// streamChat() streams text pieces to onDelta and resolves with the whole reply.

const OR_BASE = (process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/+$/, '');
export const ollamaUrl = () => (process.env.OLLAMA_URL || 'http://localhost:11434').replace(/\/+$/, '');
export const hasKey = () => !!(process.env.OPENROUTER_API_KEY || '').trim();
// Why a model can't be used right now, or null if it can.
export const notReady = entry => entry.provider === 'openrouter' && !hasKey() ? 'No OpenRouter key yet. Open Settings (top left) and paste your key.' : null;

async function readLines(res, onLine, signal) {
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  while (true) {
    if (signal?.aborted) { reader.cancel().catch(() => {}); break; }
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) onLine(line);
    }
  }
  if (buf.trim()) onLine(buf.trim());
}

async function errorText(res) {
  const body = await res.text().catch(() => '');
  try {
    const j = JSON.parse(body);
    return j.error?.message || j.error || body;
  } catch { return body || res.statusText; }
}

export async function streamChat(entry, messages, onDelta, signal) {
  let full = '';
  const push = t => { if (t) { full += t; onDelta(t); } };

  if (entry.provider === 'ollama') {
    const res = await fetch(`${ollamaUrl()}/api/chat`, {
      method: 'POST', signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: entry.model, messages, stream: true }),
    }).catch(e => { throw new Error(`Can't reach Ollama at ${ollamaUrl()}. Is it running? (${e.message})`); });
    if (!res.ok) throw new Error(`Ollama: ${await errorText(res)}`);
    await readLines(res, line => {
      const j = JSON.parse(line);
      if (j.error) throw new Error(`Ollama: ${j.error}`);
      push(j.message?.content);
    }, signal);
    return full;
  }

  if (!hasKey()) throw new Error('No OpenRouter key yet. Open Settings (top left) and paste your key.');
  const res = await fetch(`${OR_BASE}/chat/completions`, {
    method: 'POST', signal,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${process.env.OPENROUTER_API_KEY.trim()}`,
      'HTTP-Referer': 'http://localhost',
      'X-Title': 'Counsil',
    },
    body: JSON.stringify({ model: entry.model, messages, stream: true }),
  });
  if (!res.ok) throw new Error(`OpenRouter (${res.status}): ${await errorText(res)}`);
  await readLines(res, line => {
    if (!line.startsWith('data:')) return; // keep-alive comments
    const data = line.slice(5).trim();
    if (data === '[DONE]') return;
    const j = JSON.parse(data);
    if (j.error) throw new Error(`OpenRouter: ${j.error.message || JSON.stringify(j.error)}`);
    push(j.choices?.[0]?.delta?.content);
  }, signal);
  if (!full.trim()) throw new Error(`${entry.label} sent back an empty reply. Try again or pick another model.`);
  return full;
}

/* ---------- catalogs ---------- */
let orCache = { at: 0, list: [] };
export async function openrouterCatalog() {
  if (Date.now() - orCache.at < 60 * 60 * 1000 && orCache.list.length) return orCache.list;
  const res = await fetch(`${OR_BASE}/models`);
  if (!res.ok) throw new Error(`OpenRouter model list: ${res.status}`);
  const { data } = await res.json();
  const list = data
    .filter(m => (m.architecture?.output_modalities || ['text']).includes('text') && !m.id.endsWith(':batch'))
    .map(m => ({
      provider: 'openrouter',
      model: m.id,
      label: m.name.replace(/^[^:]+:\s*/, ''),
      inPrice: Number(m.pricing?.prompt) * 1e6,
      outPrice: Number(m.pricing?.completion) * 1e6,
      context: m.context_length,
      created: m.created,
    }))
    .sort((a, b) => b.created - a.created);
  orCache = { at: Date.now(), list };
  return list;
}

export async function ollamaCatalog() {
  try {
    const res = await fetch(`${ollamaUrl()}/api/tags`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return { online: false, list: [] };
    const { models = [] } = await res.json();
    return { online: true, list: models.map(m => ({ provider: 'ollama', model: m.name, label: m.name, inPrice: 0, outPrice: 0 })) };
  } catch { return { online: false, list: [] }; }
}

export async function checkKey(key) {
  const res = await fetch(`${OR_BASE}/key`, { headers: { authorization: `Bearer ${key}` } });
  if (!res.ok) throw new Error(res.status === 401 ? 'OpenRouter did not accept that key.' : `OpenRouter: ${await errorText(res)}`);
  return (await res.json()).data;
}
