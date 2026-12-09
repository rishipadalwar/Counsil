// A small, safe Markdown renderer: everything is escaped first, then a few common patterns are styled.
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');

function inline(s) {
  return s
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,!?:;]|$)/g, '$1<i>$2</i>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
}

export function md(src) {
  const out = [];
  const parts = String(src ?? '').split(/^```[^\n]*\n?/m);
  // Even parts are prose, odd parts are code (an unfinished fence while streaming still renders as code).
  parts.forEach((part, i) => {
    if (i % 2) { out.push(`<pre><button class="cp" type="button">Copy</button><code>${esc(part.replace(/\n$/, ''))}</code></pre>`); return; }
    let list = null;
    const flush = () => { if (list) { out.push(`<${list.t}>${list.items.map(x => `<li>${x}</li>`).join('')}</${list.t}>`); list = null; } };
    let para = [];
    const flushP = () => { if (para.length) { out.push(`<p>${para.join('<br>')}</p>`); para = []; } };
    for (const raw of part.split('\n')) {
      const line = esc(raw);
      let m;
      if (!raw.trim()) { flushP(); flush(); continue; }
      if ((m = raw.match(/^\s*#{1,6}\s+(.*)/))) { flushP(); flush(); out.push(`<h4>${inline(esc(m[1]))}</h4>`); continue; }
      if ((m = raw.match(/^\s*[-*•]\s+(.*)/)) || (m = raw.match(/^\s*\d+[.)]\s+(.*)/))) {
        flushP();
        const t = /^\s*\d/.test(raw) ? 'ol' : 'ul';
        if (!list || list.t !== t) { flush(); list = { t, items: [] }; }
        list.items.push(inline(esc(m[1]))); continue;
      }
      if (/^\s*(---|\*\*\*)\s*$/.test(raw)) { flushP(); flush(); out.push('<hr>'); continue; }
      flush(); para.push(inline(line));
    }
    flushP(); flush();
  });
  return out.join('');
}
