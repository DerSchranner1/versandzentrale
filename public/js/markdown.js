// Kleiner Markdown-Renderer für die Hilfeseiten (Überschriften, Absätze, Listen, Checklisten, Code, Tabellen, Links).
// Erst wird alles HTML-escaped, dann werden nur die bekannten Auszeichnungen in Tags umgesetzt – kein Fremd-HTML.

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const slug = (s) => String(s).toLowerCase().replace(/<[^>]+>/g, '').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');

function inline(text) {
  const codes = [];
  let s = esc(text).replace(/`([^`]+)`/g, (m, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
  s = s.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,:;!?]|$)/g, '$1<i>$2</i>')
    .replace(/&lt;(https?:\/\/[^\s&]+)&gt;/g, '<a href="$1" target="_blank" rel="noopener">$1</a>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, href) => {
      const ok = /^(https?:|#|mailto:)/.test(href);
      if (!ok) return label;
      const ext = /^https?:/.test(href) ? ' target="_blank" rel="noopener"' : '';
      return `<a href="${href}"${ext}>${label}</a>`;
    });
  return s.replace(/\u0000(\d+)\u0000/g, (m, i) => `<code>${codes[i]}</code>`);
}

const cells = (line) => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'));

export function markdown(src) {
  const lines = String(src).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      const buf = [];
      for (i++; i < lines.length && !/^```/.test(lines[i]); i++) buf.push(lines[i]);
      i++;
      out.push(`<pre class="code">${esc(buf.join('\n'))}</pre>`);
      continue;
    }
    const hd = /^(#{1,4})\s+(.*)$/.exec(line);
    if (hd) { const lvl = Math.min(4, hd[1].length + 1); const t = inline(hd[2]); out.push(`<h${lvl} id="${slug(hd[2])}">${t}</h${lvl}>`); i++; continue; }
    if (/^\s*\|/.test(line) && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1] || '')) {
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(cells(lines[i++]));
      out.push(`<div class="md-table"><table class="list compact"><thead><tr>${head.map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items = [];
      while (i < lines.length && (/^\s*([-*]|\d+\.)\s+/.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
        const l = lines[i];
        if (/^\s{2,}/.test(l) && !/^\s{0,1}([-*]|\d+\.)\s/.test(l)) {
          // Einrückung: Unterpunkt oder Fortsetzung des letzten Eintrags (auch eingerückter Code)
          if (/^\s+```/.test(l)) {
            const buf = [];
            for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) buf.push(lines[i].replace(/^\s{2,4}/, ''));
            items[items.length - 1] += `<pre class="code">${esc(buf.join('\n'))}</pre>`;
            i++; continue;
          }
          const sub = /^\s+([-*]|\d+\.)\s+(.*)$/.exec(l);
          items[items.length - 1] += sub ? `<div class="md-sub">• ${inline(sub[2])}</div>` : ' ' + inline(l.trim());
          i++; continue;
        }
        let t = l.replace(/^\s*([-*]|\d+\.)\s+/, '');
        const box = /^\[( |x)\]\s+/i.exec(t);
        t = box ? `<span class="md-check">${box[1].trim() ? '☑' : '☐'}</span> ${inline(t.slice(box[0].length))}` : inline(t);
        items.push(t);
        i++;
      }
      out.push(`<${ordered ? 'ol' : 'ul'}>${items.map(t => `<li>${t}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`);
      continue;
    }
    if (/^>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''));
      out.push(`<div class="msg info">${inline(buf.join(' '))}</div>`);
      continue;
    }
    if (!line.trim()) { i++; continue; }
    const buf = [];
    while (i < lines.length && lines[i].trim() && !/^(```|#{1,4}\s|\s*\||\s*([-*]|\d+\.)\s|>)/.test(lines[i])) buf.push(lines[i++]);
    if (!buf.length) { buf.push(lines[i++]); }
    out.push(`<p>${inline(buf.join(' '))}</p>`);
  }
  return out.join('\n');
}
