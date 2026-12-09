// Schlanke SVG-Diagramme mit Tooltip und Tabellenansicht
import { h } from './dom.js';

// Kategoriale Reihenfolge (validiert, feste Zuordnung je Entität)
export const SERIES = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
const NS = 'http://www.w3.org/2000/svg';
const GRID = '#e3e6e1';

function s(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) el.setAttribute(k, v);
  for (const k of kids.flat()) if (k != null) el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return el;
}

let tipEl;
function tip(e, html) {
  if (!tipEl) { tipEl = h('div.tip'); document.body.append(tipEl); }
  if (!html) { tipEl.style.display = 'none'; return; }
  tipEl.innerHTML = html;
  tipEl.style.display = 'block';
  const r = tipEl.getBoundingClientRect();
  tipEl.style.left = `${Math.min(window.innerWidth - r.width - 8, e.clientX + 12)}px`;
  tipEl.style.top = `${Math.max(8, e.clientY - r.height - 10)}px`;
}
const esc = (t) => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** Säule mit abgerundetem Datenende (oben), eckig an der Grundlinie */
function barPath(x, y, w, hgt, r = 4) {
  r = Math.min(r, w / 2, hgt);
  return `M${x},${y + hgt}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + hgt}Z`;
}
function hbarPath(x, y, w, hgt, r = 4) {
  r = Math.min(r, hgt / 2, w);
  return `M${x},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + hgt - r}Q${x + w},${y + hgt} ${x + w - r},${y + hgt}H${x}Z`;
}

function niceMax(v) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
const fmtTick = (n) => n >= 10000 ? `${Math.round(n / 1000)} Tsd.` : n.toLocaleString('de-DE');

/** Gestapelte Säulen: categories[], series [{ name, values[] }] */
const narrow = () => typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 760px)').matches;

export function columnChart({ categories, series, format = (v) => v.toLocaleString('de-DE'), height = 220, width = 640, integer = true }) {
  // Am Handy schmaler zeichnen, damit Beschriftungen lesbar bleiben
  const W = narrow() ? 380 : width, H = narrow() ? Math.min(height, 210) : height, L = 40, B = 24, T = 10, R = 8;
  const totals = categories.map((_, i) => series.reduce((a, sr) => a + (sr.values[i] || 0), 0));
  let max = niceMax(Math.max(...totals, 1));
  if (integer && max < 4) max = 4;
  const plotW = W - L - R, plotH = H - T - B;
  const band = plotW / Math.max(categories.length, 1);
  const bw = Math.min(24, Math.max(3, band * 0.62));
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img' });
  for (let k = 0; k <= 4; k++) {
    const v = (max / 4) * k, y = T + plotH - (v / max) * plotH;
    svg.append(s('line', { x1: L, x2: W - R, y1: y, y2: y, stroke: GRID, 'stroke-width': 1 }), s('text', { x: L - 6, y: y + 4, 'text-anchor': 'end' }, fmtTick(v)));
  }
  const every = Math.ceil(categories.length / Math.max(4, Math.floor(W / 60)));
  categories.forEach((c, i) => {
    const x = L + band * i + (band - bw) / 2;
    let y0 = T + plotH;
    const nonzero = series.map((sr, si) => ({ sr, si, v: sr.values[i] || 0 })).filter(x => x.v > 0);
    nonzero.forEach(({ sr, si, v }, idx) => {
      const hh = (v / max) * plotH;
      const gap = idx > 0 ? 2 : 0;
      const top = idx === nonzero.length - 1;
      const y = y0 - hh;
      const el = s('path', { d: top ? barPath(x, y, bw, Math.max(0, hh - gap)) : `M${x},${y}h${bw}v${Math.max(0, hh - gap)}h${-bw}Z`, fill: SERIES[sr.slot ?? si] });
      el.addEventListener('mousemove', (e) => tip(e, `<b>${esc(c)}</b><br>${esc(sr.name)}: ${esc(format(v))}${series.length > 1 ? `<br>Summe: ${esc(format(totals[i]))}` : ''}`));
      el.addEventListener('mouseleave', (e) => tip(e, null));
      svg.append(el);
      y0 = y;
    });
    // größere Trefferfläche für leere Tage
    const hit = s('rect', { x: L + band * i, y: T, width: band, height: plotH, fill: 'transparent' });
    hit.addEventListener('mousemove', (e) => tip(e, `<b>${esc(c)}</b><br>${series.map(sr => `${esc(sr.name)}: ${esc(format(sr.values[i] || 0))}`).join('<br>')}`));
    hit.addEventListener('mouseleave', (e) => tip(e, null));
    svg.prepend(hit);
    if (i % every === 0) svg.append(s('text', { x: L + band * i + band / 2, y: H - 6, 'text-anchor': 'middle' }, c));
  });
  svg.append(s('line', { x1: L, x2: W - R, y1: T + plotH, y2: T + plotH, stroke: '#c9d0cb', 'stroke-width': 1 }));
  const legend = series.length > 1 ? h('div.legend', series.map((sr, si) => h('span', h('i', { style: { background: SERIES[sr.slot ?? si] } }), sr.name))) : null;
  return h('div.chart', legend, svg);
}

/** Horizontale Balken für Rangfolgen: items [{ label, value }] */
export function barList({ items, format = (v) => v.toLocaleString('de-DE'), color = SERIES[0], labelWidth = 150 }) {
  const W = narrow() ? 400 : 640, rowH = 26, L = narrow() ? Math.min(labelWidth, 150) : labelWidth, R = 64;
  const H = Math.max(rowH, items.length * rowH);
  const max = Math.max(...items.map(i => i.value), 1);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img' });
  items.forEach((it, i) => {
    const y = i * rowH + 5, bh = Math.min(16, rowH - 8);
    const w = Math.max(2, (it.value / max) * (W - L - R));
    const label = it.label.length > 24 ? it.label.slice(0, 23) + '…' : it.label;
    svg.append(s('text', { x: L - 8, y: y + bh / 2 + 4, 'text-anchor': 'end', class: 'lbl' }, label));
    const bar = s('path', { d: hbarPath(L, y, w, bh), fill: color });
    bar.addEventListener('mousemove', (e) => tip(e, `<b>${esc(it.label)}</b><br>${esc(format(it.value))}${it.extra ? `<br>${esc(it.extra)}` : ''}`));
    bar.addEventListener('mouseleave', (e) => tip(e, null));
    svg.append(bar, s('text', { x: L + w + 6, y: y + bh / 2 + 4, class: 'lbl' }, format(it.value)));
  });
  return h('div.chart', svg);
}

/** Panel mit Umschalter Diagramm ↔ Tabelle */
export function chartPanel(title, chart, table, note) {
  const body = h('div.panel-b', chart);
  let showTable = false;
  const btn = h('button.btn.ghost.sm', { onclick: () => { showTable = !showTable; body.replaceChildren(showTable ? table : chart); btn.textContent = showTable ? 'Diagramm' : 'Tabelle'; } }, 'Tabelle');
  return h('div.panel', h('div.panel-h', h('h2', title), note ? h('span.small.muted', note) : null, h('div.actions', btn)), body);
}

export function simpleTable(head, rows) {
  return h('table.list.compact', h('thead', h('tr', head.map((t, i) => h('th', { class: i ? 'num' : '' }, t)))), h('tbody', rows.map(r => h('tr', r.map((c, i) => h('td', { class: i ? 'num' : '' }, c))))));
}
