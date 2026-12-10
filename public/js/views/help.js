// Hilfe: Dokumentation aus docs/ direkt in der Oberfläche (zum Lesen, Drucken als PDF und Weitergeben an Kunden)
import { h, clear, toast, copy } from '../dom.js';
import { get } from '../api.js';
import { markdown } from '../markdown.js';

export async function render(root, [name]) {
  const pages = await get('/help');
  const current = pages.find(p => p.name === name) || pages[0];
  const nav = h('div.help-nav', pages.map(p => h('a', { href: `#/hilfe/${p.name}`, class: p.name === current.name ? 'on' : '' }, p.title)));
  const body = h('div.help-body.md', h('div.empty', 'Lade …'));
  root.append(h('div.help', nav, h('div.panel', h('div.panel-h', h('h2', current.title), h('div.actions',
    h('button.btn.sm', { onclick: () => window.print(), title: 'Im Druckdialog „Als PDF speichern“ wählen' }, 'Drucken / PDF'),
    h('button.btn.sm', { onclick: () => download(page) }, 'Herunterladen (.md)'),
    h('button.btn.sm', { onclick: () => { copy(location.href); toast('Link kopiert', 'ok'); } }, 'Link kopieren'))), h('div.panel-b', body))));
  let page;
  try { page = await get(`/help/${current.name}`); } catch (e) { clear(body, h('div.msg.err', e.message)); return; }
  body.innerHTML = markdown(page.markdown);
  // Sprungmarken innerhalb der Seite (#abschnitt) nicht als Route behandeln
  body.addEventListener('click', (e) => {
    const a = e.target.closest('a[href^="#"]');
    if (!a || a.getAttribute('href').startsWith('#/')) return;
    e.preventDefault();
    body.querySelector(`[id="${CSS.escape(a.getAttribute('href').slice(1))}"]`)?.scrollIntoView({ behavior: 'smooth' });
  });
}

function download(page) {
  if (!page) return;
  const url = URL.createObjectURL(new Blob([page.markdown], { type: 'text/markdown;charset=utf-8' }));
  const a = h('a', { href: url, download: page.file.split('/').pop() });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
