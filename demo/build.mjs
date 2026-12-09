// Baut die Demo-Version als eigenständige Seite: dist/demo/index.html (+ demo-data.json aus make-data.mjs)
//   node demo/build.mjs [ausgabeordner]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.resolve(process.argv[2] || path.join(ROOT, 'dist/demo'));
let esbuild;
for (const p of [ROOT, process.env.VZ_TOOLS_DIR].filter(Boolean)) { try { esbuild = createRequire(path.join(p, 'x.js'))('esbuild'); break; } catch { /* weiter suchen */ } }
if (!esbuild) { console.error('esbuild fehlt: npm install --no-save esbuild'); process.exit(1); }

// Pfade der Oberfläche (/js, /shared) auf das Repo abbilden; Node-Module, die im Browser nicht gebraucht werden, leer ersetzen
const paths = {
  name: 'vz-paths',
  setup(b) {
    b.onResolve({ filter: /^\/(js|shared)\// }, (a) => ({ path: path.join(ROOT, a.path.startsWith('/js/') ? 'public' : '', a.path) }));
    b.onResolve({ filter: /^node:/ }, (a) => ({ path: a.path, namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export default {}; export const execFile = () => { throw new Error("nicht im Browser"); };', loader: 'js' }));
  },
};
const res = await esbuild.build({
  stdin: { contents: "import './demo/mock.js';\nimport './public/js/app.js';", resolveDir: ROOT, sourcefile: 'demo-entry.js' },
  bundle: true, format: 'iife', minify: true, target: 'es2020', charset: 'utf8', write: false, plugins: [paths], legalComments: 'none',
});
const js = res.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const css = fs.readFileSync(path.join(ROOT, 'public/css/app.css'), 'utf8');
const icon = `data:image/svg+xml;base64,${fs.readFileSync(path.join(ROOT, 'public/favicon.svg')).toString('base64')}`;
const html = `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>versandzentrale – Demo</title>
<meta name="claude:search" content="Demo der Versandsoftware versandzentrale mit Beispieldaten: Versandmaske, Sendungsliste mit Zustellstatus, Tagesabschluss, Verladekontrolle, Frachtkosten mit Rechnungsprüfung, Statistik und alle Einstellungen zum Durchklicken. Multi-Carrier-Versand für DHL, GLS und DPD mit Etikettenvorschau. Ähnlich wie sendit oder andere Versandsoftware für Lager und Packplätze.">
<link rel="icon" href="${icon}">
<style>${css}</style>
</head>
<body>
<div id="app"><div class="boot">versandzentrale (Demo) wird geladen …</div></div>
<div id="toasts" aria-live="polite"></div>
<script>${js}</script>
</body>
</html>
`;
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'index.html'), html);
console.log(`Demo-Seite: ${path.join(OUT, 'index.html')} (${(html.length / 1024).toFixed(0)} KB)${fs.existsSync(path.join(OUT, 'demo-data.json')) ? '' : ' – demo-data.json fehlt noch: node demo/make-data.mjs ' + OUT}`);
