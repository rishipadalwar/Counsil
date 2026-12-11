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
    // Thinking models (qwen3, deepseek-r1) are told not to think out loud: much faster on a laptop.
    // Any <think> block that still comes through is hidden from the reply.
    messages = messages.map(m => Array.isArray(m.content)
      ? { role: m.role, content: m.content.filter(p => p.type === 'text').map(p => p.text).join('\n\n'), images: m.content.filter(p => p.type === 'image_url').map(p => p.image_url.url.replace(/^data:[^,]+,/, '')) }
      : m);
    const call = think => fetch(`${ollamaUrl()}/api/chat`, {
      method: 'POST', signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: entry.model, messages, stream: true, keep_alive: '15m', options: { num_ctx: 8192 }, ...(think === false ? { think: false } : {}) }),
    }).catch(e => { throw new Error(`Can't reach Ollama at ${ollamaUrl()}. Is it running? Start it with "ollama serve". (${e.message})`); });
    let res = await call(false);
    if (!res.ok) {
      const err = await errorText(res);
      if (/think/i.test(err)) res = await call(undefined);
      else throw new Error(/not found/i.test(err) ? `Ollama doesn't have "${entry.model}" downloaded. Get it from the lobby, or run: ollama pull ${entry.model}` : `Ollama: ${err}`);
      if (!res.ok) throw new Error(`Ollama: ${await errorText(res)}`);
    }
    let raw = '', shown = 0;
    await readLines(res, line => {
      const j = JSON.parse(line);
      if (j.error) throw new Error(`Ollama: ${j.error}`);
      if (!j.message?.content) return;
      raw += j.message.content;
      // Hide <think>…</think>, including an unfinished one, and hold back a partial "<think" tag.
      let visible = raw.replace(/<think>[\s\S]*?(<\/think>\s*|$)/g, '');
      const cut = visible.lastIndexOf('<');
      if (cut >= 0 && cut > visible.length - 8 && '<think>'.startsWith(visible.slice(cut))) visible = visible.slice(0, cut);
      if (visible.length > shown) { push(visible.slice(shown)); shown = visible.length; }
    }, signal);
    if (!full.trim()) throw new Error(`${entry.label} sent back an empty reply. Try again or pick another model.`);
    return full.replace(/^\s+/, '');
  }

  /* ---------- OpenRouter (optional, for cloud models) ---------- */
  if (!hasKey()) throw new Error('No OpenRouter key yet. Open Settings (top left) and paste your key.');
  const call = () => fetch(`${OR_BASE}/chat/completions`, {
    method: 'POST', signal,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${process.env.OPENROUTER_API_KEY.trim()}`,
      'HTTP-Referer': 'http://localhost',
      'X-Title': 'Counsil',
    },
    body: JSON.stringify({ model: entry.model, messages, stream: true }),
  });
  // Free models are often busy (429): wait a moment and try again before giving up.
  let res;
  for (let attempt = 0; ; attempt++) {
    res = await call();
    if (res.status !== 429 || attempt >= 2) break;
    await res.text().catch(() => {});
    await new Promise(r => setTimeout(r, 2500 * (attempt + 1)));
  }
  if (!res.ok) {
    const err = await errorText(res);
    if (res.status === 429) throw new Error(`${entry.label} is busy right now (too many requests). Free models get crowded: try again in a minute, or seat a different model at this desk.`);
    if (res.status === 403 && /limit/i.test(err)) throw new Error(`Your OpenRouter key has hit its spending limit, so paid models like ${entry.label} can't answer. Add credit and raise the key's limit at openrouter.ai/keys, or seat a model marked "(free)" at this desk.`);
    if (res.status === 402) throw new Error(`${entry.label} needs OpenRouter credit. Add some at openrouter.ai, or seat a model marked "(free)" at this desk.`);
    throw new Error(`OpenRouter (${res.status}): ${err}`);
  }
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
      vision: (m.architecture?.input_modalities || []).includes('image'),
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
    return { online: true, list: models.map(m => ({ provider: 'ollama', model: m.name, label: m.name, inPrice: 0, outPrice: 0, size: m.size })) };
  } catch { return { online: false, list: [] }; }
}

export async function checkKey(key) {
  const res = await fetch(`${OR_BASE}/key`, { headers: { authorization: `Bearer ${key}` } });
  if (!res.ok) throw new Error(res.status === 401 ? 'OpenRouter did not accept that key.' : `OpenRouter: ${await errorText(res)}`);
  return (await res.json()).data;
}

// Downloads a model into Ollama, reporting progress as { status, completed, total }.
export async function ollamaPull(model, onProgress, signal) {
  const res = await fetch(`${ollamaUrl()}/api/pull`, {
    method: 'POST', signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, stream: true }),
  }).catch(e => { throw new Error(`Can't reach Ollama at ${ollamaUrl()}. Is it running? (${e.message})`); });
  if (!res.ok) throw new Error(`Ollama: ${await errorText(res)}`);
  await readLines(res, line => {
    const j = JSON.parse(line);
    if (j.error) throw new Error(`Ollama: ${j.error}`);
    onProgress(j);
  }, signal);
}

// Can this model look at images?
const OLLAMA_VISION = /llava|gemma3|vision|vl\b|-vl|minicpm-v|moondream|bakllava|qwen2\.5vl|llama4/i;
export async function canSee(entry) {
  if (!entry) return false;
  if (entry.provider === 'ollama') return OLLAMA_VISION.test(entry.model);
  try { return !!(await openrouterCatalog()).find(m => m.model === entry.model)?.vision; } catch { return false; }
}
