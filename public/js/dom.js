// DOM-Helfer, Formatierung, Modale Dialoge, Meldungen

/** h('div.cls#id', {attrs}, ...kinder) */
export function h(sel, attrs, ...children) {
  if (attrs == null || typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs)) { children.unshift(attrs); attrs = {}; }
  const [, tag = 'div', rest = ''] = /^([a-z0-9-]*)(.*)$/i.exec(sel);
  const el = document.createElement(tag || 'div');
  for (const part of rest.match(/[.#][^.#]+/g) || []) {
    if (part[0] === '.') el.classList.add(part.slice(1)); else el.id = part.slice(1);
  }
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className += (el.className ? ' ' : '') + v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'html') el.innerHTML = v;
    else if (['value', 'checked', 'selected', 'disabled', 'readOnly', 'multiple'].includes(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export const $ = (s, root = document) => root.querySelector(s);
export const $$ = (s, root = document) => [...root.querySelectorAll(s)];
export function clear(el, ...children) { el.replaceChildren(); append(el, children); return el; }

export const nf = (n, d = 2) => n === null || n === undefined || n === '' ? '' : Number(n).toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });
export const kg = (n) => `${nf(n, n % 1 ? 2 : 0)} kg`;
export const eur = (n) => n === null || n === undefined ? '–' : `${nf(n)} €`;
export function dt(s, withTime = true) {
  if (!s) return '';
  const d = new Date(/T|Z/.test(s) ? s : s.replace(' ', 'T') + 'Z');
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return new Date(s + 'T12:00:00').toLocaleDateString('de-DE');
  return withTime ? d.toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : d.toLocaleDateString('de-DE');
}
export const today = () => new Date().toLocaleDateString('sv-SE');
export const parseNum = (v) => { if (v === '' || v == null) return undefined; const n = Number(String(v).replace(/\s/g, '').replace(',', '.')); return Number.isFinite(n) ? n : undefined; };

export function debounce(fn, ms = 300) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export function toast(text, type = '', ms = 4000) {
  const el = h(`div.toast${type ? '.' + type : ''}`, text);
  document.getElementById('toasts').append(el);
  setTimeout(() => el.remove(), ms);
}

export function carTag(carrier, name) {
  return h(`span.car.${['dhl', 'gls', 'dpd'].includes(carrier) ? carrier : 'other'}`, name || carrier.toUpperCase());
}

const STATUS = { created: ['offen', 'info'], closed: ['abgeschlossen', 'ok'], cancelled: ['storniert', 'err'], error: ['Fehler', 'err'], ok: ['OK', 'ok'], partial: ['teilweise', 'warn'], done: ['gedruckt', 'ok'], queued: ['wartet', 'warn'], sending: ['sendet', 'warn'], client: ['Browser', 'info'], open: ['offen', 'info'], shipped: ['versendet', 'ok'] };
export function statusTag(s) { const [t, c] = STATUS[s] || [s, '']; return h(`span.tag${c ? '.' + c : ''}`, t); }
export function modeTag(mode) {
  if (mode === 'simulation') return h('span.tag.sim', 'Simulation');
  if (mode === 'sandbox') return h('span.tag.warn', 'Testumgebung');
  return null;
}

/** Modaler Dialog. Gibt { el, close, body } zurück. */
export function modal(title, body, { wide = false, buttons = [], onClose } = {}) {
  const bg = h('div.modal-bg');
  const close = () => { bg.remove(); document.removeEventListener('keydown', esc); onClose?.(); };
  const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  const foot = buttons.length ? h('div.modal-f', buttons.map(b => h(`button.btn${b.cls ? '.' + b.cls : ''}`, { onclick: () => b.onClick(close) }, b.label))) : null;
  const box = h(`div.modal${wide ? '.wide' : ''}`, h('div.modal-h', h('h2', title), h('button.btn.ghost.sm.x', { onclick: close, title: 'Schließen (Esc)' }, '✕')), h('div.modal-b', body), foot);
  bg.append(box);
  bg.addEventListener('mousedown', (e) => { if (e.target === bg) close(); });
  document.addEventListener('keydown', esc);
  document.body.append(bg);
  setTimeout(() => box.querySelector('input:not([type=hidden]), select, textarea, button.primary')?.focus(), 30);
  return { el: box, close };
}

export function confirmDlg(text, { ok = 'OK', danger = false } = {}) {
  return new Promise(res => {
    // Antwort zuerst festlegen: Schließen löst onClose aus, das sonst als „Abbrechen“ zählen würde
    let answer = false;
    modal('Bitte bestätigen', h('p', { style: { whiteSpace: 'pre-line' } }, text), { buttons: [
      { label: 'Abbrechen', onClick: (c) => { answer = false; c(); } },
      { label: ok, cls: danger ? 'danger' : 'primary', onClick: (c) => { answer = true; c(); } },
    ], onClose: () => res(answer) });
  });
}

/** Feldsatz aus Definition: [{key,label,type,options,...}] → { el, get(), set(obj) } */
export function form(fields, values = {}, { cols = 2 } = {}) {
  const inputs = {};
  const el = h(`div.grid.g${cols}`);
  for (const f of fields) {
    if (f.type === 'section') { el.append(h('h3.sall', { style: { marginTop: '8px' } }, f.label)); continue; }
    let input;
    const v = values[f.key] ?? f.default ?? '';
    if (f.type === 'select') input = h('select', f.options.map(([val, lab]) => h('option', { value: val, selected: String(val) === String(v) }, lab)));
    else if (f.type === 'checkbox') input = h('input', { type: 'checkbox', checked: v === true || v === 'true' || v === 1 });
    else if (f.type === 'textarea') input = h('textarea', { rows: f.rows || 4, placeholder: f.isSet ? '•••••••• (gespeichert – leer lassen = unverändert)' : f.placeholder || '', spellcheck: false }, typeof v === 'object' ? JSON.stringify(v, null, 2) : v);
    else input = h('input', { type: f.type === 'password' ? 'password' : f.type === 'number' ? 'text' : (f.type || 'text'), value: f.type === 'password' ? '' : v, placeholder: f.placeholder || (f.type === 'password' && f.isSet ? '•••••••• (gespeichert – leer lassen = unverändert)' : ''), autocomplete: f.type === 'password' ? 'new-password' : 'off', class: f.type === 'number' ? 'num' : '' });
    if (f.disabled) input.disabled = true;
    inputs[f.key] = { input, f };
    const wrap = f.type === 'checkbox'
      ? h(`label.check${f.span ? '.' + f.span : ''}`, input, f.label)
      : h(`label.field${f.span ? '.' + f.span : ''}`, h('span', f.label, f.required ? h('b.req', '*') : null), input, f.help ? h('span.hint', f.help) : null);
    el.append(wrap);
  }
  return {
    el, inputs,
    get() {
      const out = {};
      for (const [k, { input, f }] of Object.entries(inputs)) {
        if (f.type === 'checkbox') out[k] = input.checked;
        else if (f.type === 'number') out[k] = parseNum(input.value);
        else if (f.type === 'password') { if (input.value) out[k] = input.value; }
        else out[k] = input.value.trim();
      }
      return out;
    },
  };
}

export function download(url) {
  const a = h('a', { href: url, download: '' });
  document.body.append(a); a.click(); a.remove();
}

export function copy(text) {
  navigator.clipboard?.writeText(text).then(() => toast('Kopiert'), () => {});
}
