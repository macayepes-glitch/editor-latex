import * as pdfjs from './vendor/pdf.min.mjs';
pdfjs.GlobalWorkerOptions.workerSrc = new URL('vendor/pdf.worker.min.mjs', location.href).href;

const $ = s => document.querySelector(s);
const el = (t, p = {}, ...k) => { const e = Object.assign(document.createElement(t), p); e.append(...k); return e; };
const enc = new TextEncoder(), uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const IMG = /\.(png|jpe?g|gif|webp|svg)$/i, base = p => p.slice(p.lastIndexOf('/') + 1);
const num = (n, d = 1) => n.toLocaleString('es-ES', { maximumFractionDigits: d });

/* ---------- small dialogs ---------- */
let toastT;
function toast(m, ms = 6000) { const t = $('#toast'); t.textContent = m; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, ms); }
function ask({ title, text = '', value, buttons, column }) {
  return new Promise(done => {
    const d = $('#dlg'), i = d.querySelector('input'), b = d.querySelector('.b');
    d.querySelector('h2').textContent = title;
    d.querySelector('p').textContent = text; d.querySelector('p').hidden = !text;
    i.hidden = value === undefined; i.value = value || '';
    b.className = 'b' + (column ? ' v' : '');
    let out = null;
    b.replaceChildren(...buttons.map(([label, v, go]) => el('button', { textContent: label, className: go ? 'go' : '', onclick() { out = v; d.close(); } })));
    i.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); out = buttons.find(x => x[2])[1]; d.close(); } };
    d.onclose = () => done(out && value !== undefined ? i.value.trim() || null : out);
    d.showModal(); if (value !== undefined) i.select();
  });
}

/* ---------- storage: everything stays in this browser (IndexedDB) ---------- */
let idb;
const open = () => new Promise((ok, no) => {
  const r = indexedDB.open('editor-latex', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('projects', { keyPath: 'id' }); r.result.createObjectStore('files', { keyPath: ['pid', 'path'] }); };
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
function tx(store, mode, fn) {
  if (!idb) return Promise.resolve(null);
  return new Promise((ok, no) => { const t = idb.transaction(store, mode), r = fn(t.objectStore(store)); t.oncomplete = () => ok(r && r.result); t.onerror = t.onabort = () => no(t.error); });
}
const range = pid => IDBKeyRange.bound([pid, ''], [pid, '\uffff']);

let projects = [];            // {id,name,main,engine,updated,sample,backup}
let P = null;                 // open project
let files = new Map();        // path -> {text} | {bytes}
let current = '', docs = new Map();
const saveP = () => tx('projects', 'readwrite', s => s.put(P)).catch(diskError);
const saveF = path => { const f = files.get(path); return tx('files', 'readwrite', s => f ? s.put({ pid: P.id, path, ...f }) : s.delete([P.id, path])).catch(diskError); };
function diskError(e) { saveNote('No se pudo guardar en este navegador', true); console.warn(e); }

function touch(path) {        // a file changed (or was removed)
  P.updated = Date.now();
  saveF(path); saveP(); showSave(); pending.add(path); schedule();
}

const TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
function saveNote(t, warn) { const s = $('#save'); s.className = warn ? 'warn' : ''; const [a, ...r] = t.split('\n'); s.replaceChildren(el('b', { textContent: a }), r.length ? ' ' + r.join(' ') : ''); }
function showSave() {
  if (!P) return;
  if (P.sample) return saveNote('Proyecto de ejemplo.\nImporta tu zip para empezar.');
  if (!idb) return saveNote('Este navegador no deja guardar.\nDescarga el zip antes de cerrar.', true);
  const d = P.backup && new Date(P.backup).toLocaleDateString('es-ES', { day: 'numeric', month: 'long' });
  saveNote('Guardado en este navegador.\n' + (d ? 'Última copia en zip: ' + d + '.' : 'Descarga el zip para tener una copia.'));
}

/* ---------- projects ---------- */
function listProjects() {
  $('#proj').replaceChildren(...projects.slice().sort((a, b) => b.updated - a.updated).map(p => new Option(p.name, p.id, false, p.id === P?.id)));
}
function guessMain(map) {
  const c = [...map].filter(([p, f]) => /\.tex$/i.test(p) && /^[^%\n]*\\documentclass/m.test(f.text || '')).map(([p]) => p);
  const score = p => p.split('/').length * 10 - (/^(main|principal|tesis|thesis|paper|article|manuscript)\.tex$/i.test(base(p)) ? 5 : 0);
  return c.sort((a, b) => score(a) - score(b) || a.length - b.length)[0] || [...map.keys()].find(p => /\.tex$/i.test(p)) || '';
}
async function create(name, map, main, show = true, sample = false) {
  const p = { id: uid(), name, main: main || guessMain(map), engine: 'auto', updated: Date.now(), sample };
  projects.push(p);
  await tx('projects', 'readwrite', s => s.put(p)).catch(diskError);
  await tx('files', 'readwrite', s => { for (const [path, f] of map) s.put({ pid: p.id, path, ...f }); }).catch(diskError);
  if (!idb) memory.set(p.id, map);
  listProjects();
  if (show) await openProject(p.id, map);
  return p;
}
const memory = new Map();
async function openProject(id, map) {
  const p = projects.find(x => x.id === id); if (!p) return;
  if (!map) map = idb ? new Map((await tx('files', 'readonly', s => s.getAll(range(id)))).map(({ pid, path, ...f }) => [path, f])) : memory.get(id) || new Map();
  P = p; files = map; docs = new Map(); current = ''; fresh = true; pending.clear();
  try { localStorage.setItem('last', id); } catch (e) {}
  $('#engine').value = P.engine || 'auto';
  clearPdf(); listProjects(); drawTree(); showSave();
  openFile(P.main && files.has(P.main) ? P.main : [...files.keys()].sort()[0] || '');
  schedule(0);
}
async function removeProject() {
  if (await ask({ title: '¿Eliminar «' + P.name + '»?', text: 'Se borra de este navegador y no se puede recuperar. Descarga antes el zip si quieres conservarlo.', buttons: [['Eliminar', true], ['Cancelar', false, true]] }) !== true) return;
  const p = P;
  projects = projects.filter(x => x !== p);
  await tx('files', 'readwrite', s => s.delete(range(p.id))); await tx('projects', 'readwrite', s => s.delete(p.id));
  if (projects.length) openProject(projects.slice().sort((a, b) => b.updated - a.updated)[0].id); else sample();
}

/* ---------- zip in, zip out ---------- */
function toFile(bytes, path) {
  if (!IMG.test(path) && !/\.(pdf|otf|ttf|woff2?|zip|gz)$/i.test(path) && !bytes.subarray(0, 8000).includes(0)) {
    try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r\n?/g, '\n') }; } catch (e) {
      if (/\.(tex|bib|sty|cls|txt|bst)$/i.test(path)) return { text: new TextDecoder('windows-1252').decode(bytes).replace(/\r\n?/g, '\n'), };
    }
  }
  return { bytes };
}
const clean = p => p.replace(/\\/g, '/').split('/').filter(s => s && s !== '.' && s !== '..').join('/');
const junk = p => /(^|\/)(__MACOSX|\.git|\.DS_Store|Thumbs\.db)(\/|$)/.test(p);
function strip(map) {                      // drop one folder that wraps everything
  for (;;) {
    const tops = new Set([...map.keys()].map(p => p.includes('/') ? p.split('/')[0] : ''));
    if (tops.size !== 1 || tops.has('')) return map;
    const n = [...tops][0].length + 1; map = new Map([...map].map(([p, f]) => [p.slice(n), f]));
  }
}
const isDoc = m => [...m].some(([p, f]) => /\.tex$/i.test(p) && /\\documentclass/.test(f.text || ''));
async function importZip(bytes, name) {
  setState('busy', 'Abriendo el zip…'); await new Promise(r => setTimeout(r, 30));
  let raw;
  try { raw = fflate.unzipSync(bytes); } catch (e) { setState('bad', 'Zip no válido'); return toast('Ese archivo no se pudo abrir como zip. Vuelve a descargarlo desde Prism.'); }
  let all = new Map(); const inner = [];
  for (const [k, b] of Object.entries(raw)) {
    const p = clean(k); if (!p || k.endsWith('/') || junk(p)) continue;
    if (/\.zip$/i.test(p)) inner.push([base(p).replace(/\.zip$/i, ''), b]); else all.set(p, toFile(b, p));
  }
  name = name.replace(/\.zip$/i, '');
  let n = 0;
  for (const [nm, b] of inner) n += await importZip(b, nm) || 0;      // "export all": one zip per project
  all = strip(all);
  if (inner.length && !isDoc(all)) { if (n) toast(n + ' proyectos importados.'); return n; }
  if (!all.size) { setState('bad', 'Zip vacío'); toast('El zip no contiene archivos.'); return 0; }
  const groups = new Map();
  for (const [p, f] of all) { const t = p.includes('/') ? p.split('/')[0] : ''; if (!groups.has(t)) groups.set(t, new Map()); groups.get(t).set(t ? p.slice(t.length + 1) : p, f); }
  const many = [...groups].filter(([t, m]) => t && isDoc(m));
  if (many.length > 1 && !(groups.get('') && isDoc(groups.get('')))) {
    const c = await ask({ title: 'Este zip trae ' + many.length + ' documentos', text: 'Hay varias carpetas y cada una tiene su propio documento LaTeX.', column: true, buttons: [['Crear un proyecto por carpeta', 'split', true], ['Dejarlo todo en un solo proyecto', 'one']] });
    if (!c) { setState('ok', 'Importación cancelada'); return 0; }
    if (c === 'split') { for (const [t, m] of many) await create(t, m, '', t === many[many.length - 1][0]); toast(many.length + ' proyectos importados. Elígelos en la lista de arriba.'); return many.length; }
  }
  await create(name, all);
  if (!isDoc(all)) toast('No encuentro ningún archivo con \\documentclass. Marca tú el documento principal con el menú ⋯ de la lista de archivos.', 10000);
  else toast('Importado: ' + all.size + ' archivos. Documento principal: ' + P.main);
  return 1;
}
function save(filename, data) {
  const a = el('a', { href: URL.createObjectURL(data), download: filename });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
const nice = s => s.replace(/[^\p{L}\p{N} ._-]/gu, '').trim() || 'documento';
function exportZip() {
  const o = {}; for (const [p, f] of files) o[p] = f.text !== undefined ? enc.encode(f.text) : f.bytes;
  save(nice(P.name) + '.zip', new Blob([fflate.zipSync(o, { level: 6 })], { type: 'application/zip' }));
  P.backup = Date.now(); saveP(); showSave();
}

/* ---------- file list ---------- */
function drawTree() {
  const t = $('#tree'); t.replaceChildren(); let last = '';
  const key = p => (p.includes('/') ? '1' : '0') + p.toLowerCase();
  for (const p of [...files.keys()].sort((a, b) => { const da = a.slice(0, a.lastIndexOf('/') + 1), dbb = b.slice(0, b.lastIndexOf('/') + 1); return da === dbb ? key(a).localeCompare(key(b)) : da.localeCompare(dbb); })) {
    const dir = p.slice(0, Math.max(0, p.lastIndexOf('/')));
    if (dir !== last) { if (dir) t.append(el('li', { className: 'dir', textContent: dir + '/' })); last = dir; }
    const li = el('li', { className: 'f' }, el('button', { className: 'n', textContent: base(p), title: p, onclick: () => openFile(p, true) }));
    if (p === P.main) li.append(el('span', { className: 'm', textContent: 'principal' }));
    const o = el('button', { className: 'o', textContent: '⋯', onclick: () => fileMenu(p) }); o.setAttribute('aria-label', 'Opciones de ' + p); li.append(o);
    if (p === current) li.setAttribute('aria-current', 'true');
    t.append(li);
  }
}
async function fileMenu(p) {
  const c = await ask({ title: base(p), text: p, column: true, buttons: [...(/\.tex$/i.test(p) && p !== P.main ? [['Usar como documento principal', 'main', true]] : []), ['Cambiar el nombre o moverlo', 'name'], ['Descargar', 'dl'], ['Eliminar', 'del'], ['Cerrar', '']] });
  if (c === 'main') { P.main = p; saveP(); clearPdf(); drawTree(); schedule(0); }
  if (c === 'dl') { const f = files.get(p); save(base(p), new Blob([f.text ?? f.bytes])); }
  if (c === 'name') {
    const n = clean(await ask({ title: 'Nuevo nombre', text: 'Usa / para ponerlo en una carpeta: capitulos/uno.tex', value: p, buttons: [['Guardar', true, true], ['Cancelar', null]] }) || '');
    if (!n || n === p) return; if (files.has(n)) return toast('Ya existe un archivo con ese nombre.');
    files.set(n, files.get(p)); files.delete(p); docs.delete(p); if (P.main === p) P.main = n;
    touch(n); touch(p); if (current === p) { current = ''; openFile(n); } drawTree();
  }
  if (c === 'del' && await ask({ title: '¿Eliminar ' + base(p) + '?', text: 'No se puede deshacer.', buttons: [['Eliminar', true], ['Cancelar', false, true]] }) === true) {
    files.delete(p); docs.delete(p); if (P.main === p) P.main = guessMain(files); touch(p);
    if (current === p) { current = ''; openFile(P.main); } drawTree();
  }
}
async function addFiles(list) {
  for (const f of list) {
    const b = new Uint8Array(await f.arrayBuffer());
    if (/\.zip$/i.test(f.name)) { await importZip(b, f.name); continue; }
    const p = clean(f.name), had = [...files.keys()].find(k => base(k) === p) || p;
    if (P.sample) { P.sample = false; }
    files.set(had, toFile(b, had)); docs.delete(had); touch(had); if (current === had) { current = ''; openFile(had); }
  }
  drawTree();
}

/* ---------- editor ---------- */
const cm = CodeMirror($('#cm'), { lineNumbers: true, lineWrapping: true, matchBrackets: true, autoCloseBrackets: '(){}[]$$', styleActiveLine: true, mode: 'stex', indentUnit: 2, spellcheck: false, inputStyle: 'contenteditable',
  extraKeys: { 'Ctrl-S': () => compile(), 'Cmd-S': () => compile(), 'Ctrl-Enter': () => compile(), 'Cmd-Enter': () => compile(), 'Ctrl-/': 'toggleComment', 'Cmd-/': 'toggleComment', 'Ctrl-Space': c => c.showHint({ hint, completeSingle: false }), Tab: c => c.somethingSelected() ? c.indentSelection('add') : c.replaceSelection('  '), Enter: closeEnv } });
cm.getInputField().setAttribute('aria-label', 'Texto del archivo');
function closeEnv(c) {                     // Enter after \begin{x} writes \end{x}
  const cur = c.getCursor(), line = c.getLine(cur.line), m = /^(\s*).*\\begin\{([^}]+)\}(?:\[[^\]]*\]|\{[^}]*\})*$/.exec(line.slice(0, cur.ch));
  if (!m || line.slice(cur.ch).trim() || c.somethingSelected()) return CodeMirror.Pass;
  const all = c.getValue(), k = s => all.split(s).length;
  if (k('\\begin{' + m[2] + '}') <= k('\\end{' + m[2] + '}')) return CodeMirror.Pass;
  c.replaceSelection('\n' + m[1] + '  \n' + m[1] + '\\end{' + m[2] + '}'); c.setCursor(cur.line + 1, m[1].length + 2);
}
const WORDS = 'begin chapter section subsection subsubsection paragraph textbf textit emph texttt underline footnote label ref eqref cite caption includegraphics input include item frac sqrt sum int alpha beta gamma delta lambda mu sigma omega centering hline toprule midrule bottomrule newcommand usepackage tableofcontents newpage url href left right mathbf mathbb mathcal quad noindent'.split(' ');
const ENVS = 'itemize enumerate equation align figure table tabular center abstract quote description verbatim matrix pmatrix cases theorem proof tikzpicture minipage'.split(' ');
function hint(c) {
  const cur = c.getCursor(), l = c.getLine(cur.line).slice(0, cur.ch), text = [...files].filter(([p]) => /\.(tex|bib)$/i.test(p)).map(([, f]) => f.text || '').join('\n');
  const all = re => [...new Set([...text.matchAll(re)].map(m => m[1].trim()))];
  let m, list = [], word = '';
  if ((m = /\\\w*cite\w*\*?(?:\[[^\]]*\])*\{(?:[^}]*,)?\s*([^},]*)$/.exec(l))) { word = m[1]; list = all(/@\w+\s*\{\s*([^,\s]+)\s*,/g); }
  else if ((m = /\\\w*ref\w*\*?\{([^}]*)$/i.exec(l))) { word = m[1]; list = all(/\\label\{([^}]+)\}/g); }
  else if ((m = /\\(?:includegraphics(?:\[[^\]]*\])?|input|include)\{([^}]*)$/.exec(l))) { word = m[1]; list = [...files.keys()].filter(p => /graphics/.test(m[0]) ? /\.(png|jpe?g|pdf)$/i.test(p) : /\.tex$/i.test(p)); }
  else if ((m = /\\(?:begin|end)\{([^}]*)$/.exec(l))) { word = m[1]; list = [...new Set([...ENVS, ...all(/\\begin\{([^}]+)\}/g)])]; }
  else if ((m = /\\([a-zA-Z]+)$/.exec(l))) { word = m[1]; list = [...new Set([...WORDS, ...all(/\\(?:re)?newcommand\*?\{?\\([a-zA-Z]+)/g)])]; }
  const w = word.toLowerCase(); list = list.filter(x => x.toLowerCase().includes(w) && x !== word).sort((a, b) => b.toLowerCase().startsWith(w) - a.toLowerCase().startsWith(w)).slice(0, 40);
  return { list, from: CodeMirror.Pos(cur.line, cur.ch - word.length), to: cur };
}
let loading = false;
cm.on('change', (c, ch) => {
  if (loading || !current || !files.has(current)) return;
  if (P.sample) { P.sample = false; P.name = 'Mi primer proyecto'; listProjects(); }
  files.set(current, { text: c.getValue() }); touch(current); clearBad();
  if (ch.origin === '+input' && /[\\{,\w]/.test(ch.text[ch.text.length - 1].slice(-1))) {
    const l = c.getLine(c.getCursor().line).slice(0, c.getCursor().ch);
    if (/\\(\w*cite\w*\*?(\[[^\]]*\])*|\w*ref|begin|includegraphics(\[[^\]]*\])?|input|include)\{[^}]*$/.test(l) || /\\[a-zA-Z]{2,}$/.test(l)) c.showHint({ hint, completeSingle: false });
  }
});
let picUrl;
function openFile(p, byHand) {
  if (byHand) view('edit');
  current = p; const f = files.get(p), pic = $('#pic');
  if (picUrl) { URL.revokeObjectURL(picUrl); picUrl = null; }
  if (f && f.text === undefined) {
    pic.hidden = false;
    if (IMG.test(p)) { picUrl = URL.createObjectURL(new Blob([f.bytes], { type: TYPES[p.split('.').pop().toLowerCase()] || 'image/svg+xml' })); pic.replaceChildren(el('div', {}, el('img', { src: picUrl, alt: p }), el('p', { textContent: base(p) + ' · ' + num(f.bytes.length / 1024, 0) + ' KB' }))); }
    else pic.replaceChildren(el('p', { textContent: base(p) + ' no es un archivo de texto (' + num(f.bytes.length / 1024, 0) + ' KB).' }));
  } else {
    pic.hidden = true; loading = true;
    if (!docs.has(p)) docs.set(p, CodeMirror.Doc(f ? f.text : '', /\.(tex|sty|cls|bib|bbl|ltx)$/i.test(p) ? 'stex' : 'text/plain'));
    cm.swapDoc(docs.get(p)); cm.setOption('readOnly', f ? false : 'nocursor'); loading = false; cm.refresh();
  }
  drawTree();
}
let bad = [];
const clearBad = () => { for (const [d, h] of bad) d.removeLineClass(h, 'background', 'badline'); bad = []; };
function jump(path, line) {
  if (!files.has(path)) return toast('Ese aviso viene de un paquete, no de tus archivos: ' + path);
  openFile(path, true); cm.setCursor(line - 1, 0); cm.scrollIntoView({ line: line - 1, ch: 0 }, 160); cm.focus();
}

/* ---------- compile ---------- */
let worker, ready = false, running = false, again = false, fresh = true, timer, lastPdf = null, sync = null;
const pending = new Set();
const setState = (c, t) => { $('#state').className = c; $('#stateText').textContent = t; };
const STEP = { tex: 'Compilando', bib: 'Bibliografía', biber: 'Bibliografía (biber)', pdf: 'Creando el PDF', fonts: 'Descargando fuentes' };
function startWorker() {
  ready = false; worker = new Worker('engine.js');
  worker.onerror = e => fail(e.message || 'no se pudo iniciar');
  worker.onmessage = ({ data: m }) => {
    if (m.type === 'progress') { const f = Math.min(1, m.got / m.total); $('#bar').style.width = f < 1 ? f * 100 + '%' : '0'; if (f < 1) { setState('busy', 'Descargando LaTeX: ' + num(m.got / 1e6, 0) + ' de ' + num(m.total / 1e6, 0) + ' MB'); $('#emptyT').textContent = 'Preparando LaTeX… ' + Math.round(f * 100) + ' %'; } }
    if (m.type === 'ready') { ready = true; $('#emptyT').textContent = 'Compilando…'; $('#emptyS').textContent = ''; schedule(0); }
    if (m.type === 'status') setState('busy', STEP[m.key] + (m.pass > 1 ? ' (pasada ' + m.pass + ')' : '') + '…');
    if (m.type === 'done') finished(m);
    if (m.type === 'fatal') fail(m.message);
    if (m.type === 'crash') { console.warn(m.message); running = false; fresh = true; worker.terminate(); startWorker(); setState('bad', 'Se ha reiniciado LaTeX'); }
  };
}
function fail(m) { running = false; setState('bad', 'LaTeX no arranca'); $('#emptyT').textContent = 'No se pudo cargar LaTeX'; $('#emptyS').textContent = 'Comprueba la conexión y recarga la página. Detalle: ' + m; }
function schedule(ms = 600) {
  clearTimeout(timer);
  if (ms && !$('#live').checked) return;
  timer = setTimeout(compile, ms);
}
function engineFor() {
  if (P.engine && P.engine !== 'auto') return P.engine;
  const main = files.get(P.main)?.text || '', magic = /^%\s*!\s*TE?X\s+(?:TS-)?program\s*=\s*(\w+)/im.exec(main)?.[1]?.toLowerCase() || '';
  const rc = [...files].find(([p]) => /(^|\/)\.?latexmkrc$/i.test(p))?.[1]?.text || '', mode = /^\s*\$pdf_mode\s*=\s*(\d)/m.exec(rc)?.[1];
  if (/xe/.test(magic) || mode === '5') return 'xelatex';
  if (/lua/.test(magic) || mode === '4') return 'lualatex';
  if (/pdf/.test(magic)) return 'pdflatex';
  const all = [...files].filter(([p]) => /\.(tex|sty|cls)$/i.test(p)).map(([, f]) => f.text || '').join('\n').replace(/(^|[^\\])%.*/g, '$1');
  if (/\\directlua|\{luacode\}|\\RequireLuaTeX/.test(all)) return 'lualatex';
  if (/\\(usepackage|RequirePackage)(\[[^\]]*\])?\{[^}]*\b(fontspec|unicode-math|polyglossia|xeCJK|mathspec)\b/.test(all) && !/\\(ifxetex|ifluatex|ifPDFTeX|iftutex|ifXeTeX|ifLuaTeX)/i.test(all)) return 'xelatex';
  return 'pdflatex';
}
let ran = '';
function compile() {
  clearTimeout(timer);
  if (!P) return;
  if (!P.main || !files.has(P.main)) { setState('bad', 'Falta el documento principal'); return; }
  if (!ready || running) { again = running; return; }
  running = true; again = false; ran = P.id;
  const send = p => { const f = files.get(p); return { path: p, data: f.text !== undefined ? enc.encode(f.text) : f.bytes }; };
  const list = fresh ? [...files.keys()] : [...pending].filter(p => files.has(p));
  const msg = { type: 'compile', reset: fresh, write: list.map(send), remove: [...pending].filter(p => !files.has(p)), main: P.main, engine: engineFor() };
  fresh = false; pending.clear(); setState('busy', 'Compilando…');
  worker.postMessage(msg);
}
async function finished(m) {
  running = false;
  if (ran !== P?.id) return schedule(0);
  const { errors, warnings } = readLog(m.log + '\n' + m.tool, m.root);
  if (m.net) errors.unshift({ t: 'Sin conexión', d: 'Hace falta descargar un paquete de LaTeX que este documento usa. Conéctate y pulsa Compilar.' });
  if (m.pdf) { lastPdf = m.pdf; sync = m.sync ? { gz: m.sync, root: m.root } : null; $('#pdfdl').disabled = false; await showPdf(m.pdf.slice()); }
  else if (!errors.length) errors.push({ t: 'No se generó el PDF', d: 'Mira el registro para ver el motivo.' });
  $('#empty').hidden = !!lastPdf; if (!lastPdf) { $('#emptyT').textContent = 'Todavía no hay PDF'; $('#emptyS').textContent = 'Corrige los errores de la lista y se compilará solo.'; }
  showLog(errors, warnings, m.log + '\n' + m.tool);
  setState(errors.length ? 'bad' : 'ok', errors.length ? (errors.length === 1 ? '1 error' : errors.length + ' errores') + (m.pdf ? '' : ' · PDF anterior') : 'Al día · ' + num(m.ms / 1000) + ' s');
  if (!m.pdf && !lastPdf) setState('bad', errors.length + (errors.length === 1 ? ' error' : ' errores'));
  if (again || pending.size) schedule(again ? 0 : 600);
}

/* ---------- errors, in Spanish ---------- */
const MEAN = [[/Undefined control sequence/, 'Comando desconocido'], [/File `(.+?)' not found/, 'Falta el archivo $1'], [/Environment (\S+) undefined/, 'Entorno desconocido: $1'], [/Missing \$ inserted/, 'Falta un $ (símbolo matemático fuera de una fórmula)'],
  [/begin\{(.+?)\}.* ended by \\end\{(.+?)\}/, '\\begin{$1} se cierra con \\end{$2}'], [/Missing \} inserted|File ended while scanning|Paragraph ended before/, 'Falta cerrar una llave }'], [/Extra \}|Too many \}/, 'Sobra una llave }'], [/Extra alignment tab/, 'Sobran & en una fila de la tabla'],
  [/Misplaced alignment tab/, 'Hay un & fuera de una tabla: escribe \\&'], [/Missing \\begin\{document\}/, 'Hay texto antes de \\begin{document}'], [/Command (\S+) already defined/, 'El comando $1 ya existe'], [/Unicode character (.+?) /, 'Carácter no admitido: $1'], [/Missing number/, 'Falta un número o una medida'], [/Illegal unit/, 'Falta la unidad de una medida (cm, pt…)'],
  [/Double (super|sub)script/, 'Dos índices seguidos: usa llaves'], [/Option clash for package (\S+?)\.?$/, 'El paquete $1 se carga dos veces con opciones distintas'], [/fontspec.*(cannot be found|not found)/i, 'No se encuentra la fuente'], [/requires either XeTeX or LuaTeX|fontspec.*XeTeX/i, 'Este documento necesita XeLaTeX o LuaLaTeX: cámbialo arriba'], [/Emergency stop|Fatal error/, 'LaTeX se detuvo aquí']];
function readLog(log, root) {
  const errors = [], warnings = [], L = log.split('\n'), seen = new Set(), dir = root.replace('/home/web_user/project', '').slice(1);
  const own = p => { p = p.replace(root + '/', '').replace(/^\.\//, ''); return dir && !p.startsWith('/') ? clean(dir + '/' + p) : p; };
  L.forEach((l, i) => {
    let m = /^(\.?[^:\n]*\.\w+):(\d+): (.*)$/.exec(l), path, line, msg;
    if (m) { path = own(m[1]); line = +m[2]; msg = m[3]; }
    else if (/^! /.test(l)) { msg = l.slice(2); const k = L.slice(i, i + 12).map(x => /^l\.(\d+)/.exec(x)).find(Boolean); line = k ? +k[1] : 0; path = line ? P.main : ''; }
    if (msg) {
      if (/==> Fatal error|Emergency stop/.test(msg) && errors.length) return;
      const r = MEAN.find(([x]) => x.test(msg)), ctx = L.slice(i + 1, i + 8).find(x => /^l\.\d+/.test(x)) || '';
      let t = r ? msg.match(r[0]).reduce((s, g, n) => n ? s.replace('$' + n, () => g || '') : s, r[1]) : msg;
      if (/Undefined control/.test(msg)) { const c = /(\\[A-Za-z@]+|\\.)\s*$/.exec(ctx); if (c) t += ': ' + c[1]; }
      const k = t + path + line; if (seen.has(k)) return; seen.add(k);
      errors.push({ t, d: r ? msg : '', path, line });
    }
    if ((m = /Warning: (?:Citation|Reference) [`'](.+?)' .*?undefined(?: on input line (\d+))?/.exec(l))) { const c = /Citation/.test(l), k = 'w' + m[1]; if (!seen.has(k)) { seen.add(k); warnings.push({ t: c ? 'Cita sin entrada en la bibliografía: ' + m[1] : 'Referencia sin \\label: ' + m[1], d: '' }); } }
    if (/^(ERROR|I couldn't open|I found no)/.test(l)) warnings.push({ t: 'Bibliografía', d: l });
  });
  return { errors, warnings };
}
function showLog(errors, warnings, raw) {
  clearBad();
  const item = (e, w) => { const b = el('button', { onclick: () => e.path && jump(e.path, e.line || 1) }, el('b', { textContent: e.t }), e.path ? ' · ' + base(e.path) + (e.line ? ', línea ' + e.line : '') : ''); if (e.d) b.append(el('small', { textContent: e.d })); return el('li', { className: w ? 'w' : '' }, b); };
  $('#probs').replaceChildren(...errors.slice(0, 60).map(e => item(e)), ...warnings.slice(0, 40).map(e => item(e, 1)));
  $('#sum').textContent = !errors.length && !warnings.length ? 'Sin errores' : [errors.length && errors.length + (errors.length === 1 ? ' error' : ' errores'), warnings.length && warnings.length + (warnings.length === 1 ? ' aviso' : ' avisos')].filter(Boolean).join(' y ');
  $('#raw').textContent = raw;
  for (const e of errors) if (e.path && e.line && docs.has(e.path)) { const d = docs.get(e.path); if (e.line <= d.lineCount()) { const h = d.getLineHandle(e.line - 1); d.addLineClass(h, 'background', 'badline'); bad.push([d, h]); } }
}

/* ---------- PDF ---------- */
let pdf = null, zoom = 0, gen = 0, sizes = [];
const box = $('#pages');
const scaleOf = i => (zoom || Math.max(.2, (box.clientWidth - 32) / Math.max(...sizes.map(s => s.w))));
function clearPdf() { gen++; pdf?.destroy?.(); pdf = null; lastPdf = null; sync = null; sizes = []; box.replaceChildren(); box.scrollTop = 0; $('#pdfdl').disabled = true; $('#pn').textContent = ''; $('#empty').hidden = false; if (ready) { $('#emptyT').textContent = 'Compilando…'; $('#emptyS').textContent = ''; } }
async function showPdf(bytes) {
  const g = ++gen, doc = await pdfjs.getDocument({ data: bytes, isEvalSupported: false }).promise;
  if (g !== gen) return doc.destroy();
  const s = []; for (let i = 1; i <= doc.numPages; i++) { const v = (await doc.getPage(i)).getViewport({ scale: 1 }); s.push({ w: v.width, h: v.height }); }
  if (g !== gen) return doc.destroy();
  const old = pdf; pdf = doc; sizes = s;
  while (box.children.length > s.length) box.lastChild.remove();
  while (box.children.length < s.length) { const d = el('div', { className: 'pg' }); d.dataset.i = box.children.length; box.append(d); }
  layout(); setTimeout(() => old?.destroy(), 500);
}
function layout() {
  [...box.children].forEach((d, i) => { const k = scaleOf(i); d.style.width = Math.round(sizes[i].w * k) + 'px'; d.style.height = Math.round(sizes[i].h * k) + 'px'; d.dataset.g = ''; });
  paint();
}
async function paint() {
  if (!pdf) return;
  const g = gen, doc = pdf, top = box.scrollTop, H = box.clientHeight; let at = 1;
  for (const d of [...box.children]) {
    const y = d.offsetTop - box.offsetTop;
    if (y <= top + H / 2) at = +d.dataset.i + 1;
    if (y > top + H * 2 || y + d.offsetHeight < top - H) { if (d.dataset.g !== g + '') d.dataset.g = ''; if (y > top + H * 6 || y + d.offsetHeight < top - H * 6) d.replaceChildren(); continue; }
    const mark = g + ':' + d.style.width; if (d.dataset.g === mark) continue; d.dataset.g = mark;
    const page = await doc.getPage(+d.dataset.i + 1), r = Math.min(3, devicePixelRatio || 1), v = page.getViewport({ scale: scaleOf(+d.dataset.i) * r });
    if (g !== gen) return;
    const c = el('canvas', { width: Math.floor(v.width), height: Math.floor(v.height) });
    try { await page.render({ canvasContext: c.getContext('2d'), viewport: v }).promise; } catch (e) { d.dataset.g = ''; continue; }
    if (g === gen && d.dataset.g === mark) { d.querySelector('canvas')?.remove(); d.prepend(c); }
  }
  $('#pn').textContent = 'Página ' + at + ' de ' + sizes.length;
}
let st; box.addEventListener('scroll', () => { clearTimeout(st); st = setTimeout(paint, 60); }, { passive: true });
let lw = 0; const sizer = new ResizeObserver(() => { if (box.clientWidth && Math.abs(box.clientWidth - lw) > 4) { lw = box.clientWidth; if (pdf) layout(); } }); sizer.observe(box);
const setZoom = f => { if (!pdf) return; zoom = f ? Math.min(5, Math.max(.3, scaleOf(0) * f)) : 0; layout(); };

/* SyncTeX: double click in the PDF goes to the source line, and back */
function points() {
  if (!sync) return []; if (sync.pts) return sync.pts;
  const t = new TextDecoder().decode(fflate.gunzipSync(sync.gz)), names = {}, pts = []; let page = 0, unit = 1, mag = 1000, x0 = 0, y0 = 0;
  for (const l of t.split('\n')) {
    let m;
    if (l.startsWith('Input:')) { m = /^Input:(\d+):(.*)$/.exec(l); names[m[1]] = clean(m[2].replace(/\/\.\//g, '/')); }
    else if (l.startsWith('Unit:')) unit = +l.slice(5); else if (l.startsWith('Magnification:')) mag = +l.slice(14);
    else if (l.startsWith('X Offset:')) x0 = +l.slice(9); else if (l.startsWith('Y Offset:')) y0 = +l.slice(9);
    else if (l[0] === '{') page = +l.slice(1);
    else if ('xkg$h('.includes(l[0] || '~') && (m = /^.(\d+),(\d+)(?:,-?\d+)?:(-?\d+),(-?\d+)/.exec(l))) { const f = unit * (mag / 1000) / 65781.76; pts.push({ f: m[1], line: +m[2], page, x: (+m[3] + x0) * f, y: (+m[4] + y0) * f }); }
  }
  const root = clean(sync.root), pre = 'home/web_user/project/';
  for (const p of pts) { const n = names[p.f] || ''; p.path = n.startsWith(pre) ? n.slice(pre.length) : clean((root + '/').replace(pre, '').replace(/^home\/web_user\/project\/?/, '') + n); }
  return (sync.pts = pts.filter(p => files.has(p.path)));
}
box.addEventListener('dblclick', e => {
  const d = e.target.closest('.pg'); if (!d) return;
  const r = d.getBoundingClientRect(), k = scaleOf(+d.dataset.i), x = (e.clientX - r.left) / k, y = (e.clientY - r.top) / k; let best, bd = 1e9;
  for (const p of points()) if (p.page === +d.dataset.i + 1) { const dy = p.y - y, c = (dy < -2 ? -dy * 6 : dy * 4) + Math.abs(p.x - x) * .4; if (c < bd) { bd = c; best = p; } }
  if (best) jump(best.path, best.line); getSelection()?.removeAllRanges();
});
function forward() {
  const line = cm.getCursor().line + 1; let best, bd = 1e9;
  for (const p of points()) if (p.path === current) { const c = Math.abs(p.line - line) + (p.line < line ? .5 : 0); if (c < bd) { bd = c; best = p; } }
  if (!best) return toast('Esta línea no aparece en el PDF.');
  view('pdf'); const d = box.children[best.page - 1], y = best.y * scaleOf(best.page - 1);
  box.scrollTo({ top: d.offsetTop - box.offsetTop + y - box.clientHeight / 3 }); const k = el('div', { className: 'mark' }); k.style.top = y - 14 + 'px'; d.append(k); setTimeout(() => k.remove(), 1700);
}

/* ---------- controls ---------- */
function view(v) { $('main').dataset.v = v; document.querySelectorAll('#tabs button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === v)); if (v === 'edit') cm.refresh(); if (v === 'pdf') setTimeout(paint, 60); }
document.querySelectorAll('#tabs button').forEach(b => { b.onclick = () => view(b.dataset.v); });
$('#proj').onchange = e => openProject(e.target.value);
$('#imp').onclick = () => $('#pickzip').click();
$('#pickzip').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (f) importZip(new Uint8Array(await f.arrayBuffer()), f.name); };
$('#upf').onclick = () => $('#pickf').click();
$('#pickf').onchange = e => { const l = [...e.target.files]; e.target.value = ''; addFiles(l); };
$('#newf').onclick = async () => {
  const n = clean(await ask({ title: 'Archivo nuevo', text: 'Usa / para ponerlo en una carpeta: capitulos/uno.tex', value: 'nuevo.tex', buttons: [['Crear', true, true], ['Cancelar', null]] }) || '');
  if (!n) return; if (files.has(n)) return openFile(n, true);
  files.set(n, { text: '' }); if (P.sample) P.sample = false; touch(n); openFile(n, true); cm.focus();
};
$('#more').onclick = async () => {
  const c = await ask({ title: P.name, column: true, buttons: [['Descargar el proyecto en zip', 'zip', true], ['Cambiar el nombre', 'name'], ['Crear un proyecto en blanco', 'new'], ['Elegir el compilador', 'eng'], ['Eliminar el proyecto', 'del'], ['Cerrar', '']] });
  if (c === 'zip') exportZip();
  if (c === 'del') removeProject();
  if (c === 'eng') { const v = await ask({ title: 'Compilador', text: 'En automático se elige según los paquetes del documento.', column: true, buttons: [['Automático', 'auto', P.engine === 'auto'], ['pdfLaTeX', 'pdflatex', P.engine === 'pdflatex'], ['XeLaTeX', 'xelatex', P.engine === 'xelatex'], ['LuaLaTeX', 'lualatex', P.engine === 'lualatex']] }); if (v) { $('#engine').value = v; $('#engine').onchange({ target: $('#engine') }); } }
  if (c === 'new') create('Proyecto nuevo', new Map([['main.tex', { text: '\\documentclass[11pt,a4paper]{article}\n\\usepackage[utf8]{inputenc}\n\\usepackage[T1]{fontenc}\n\\usepackage[spanish]{babel}\n\n\\begin{document}\n\nEscribe aquí.\n\n\\end{document}\n' }]]));
  if (c === 'name') { const n = await ask({ title: 'Nombre del proyecto', value: P.name, buttons: [['Guardar', true, true], ['Cancelar', null]] }); if (n) { P.name = n; P.sample = false; saveP(); listProjects(); showSave(); } }
};
$('#engine').onchange = e => { P.engine = e.target.value; saveP(); schedule(0); };
$('#live').onchange = e => { try { localStorage.setItem('live', e.target.checked ? 1 : 0); } catch (x) {} if (e.target.checked) schedule(0); };
$('#run').onclick = compile;
$('#pdfdl').onclick = () => lastPdf && save(nice(P.name) + '.pdf', new Blob([lastPdf], { type: 'application/pdf' }));
$('#zi').onclick = () => setZoom(1.2); $('#zo').onclick = () => setZoom(1 / 1.2); $('#zf').onclick = () => setZoom(0);
$('#fwd').onclick = forward;
$('#rawb').onclick = e => { const on = $('#raw').hidden; $('#raw').hidden = !on; $('#probs').hidden = on; e.target.setAttribute('aria-pressed', on); e.target.textContent = on ? 'Errores' : 'Registro'; };
addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); compile(); } });
let drag = 0;
addEventListener('dragenter', e => { if (e.dataTransfer?.types.includes('Files')) { drag++; $('#drop').hidden = false; } });
addEventListener('dragleave', () => { if (--drag <= 0) { drag = 0; $('#drop').hidden = true; } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); drag = 0; $('#drop').hidden = true; if (e.dataTransfer?.files.length) addFiles([...e.dataTransfer.files]); });
const grip = $('#grip');
grip.onpointerdown = e => { grip.setPointerCapture(e.pointerId); grip.onpointermove = m => { const r = $('main').getBoundingClientRect(), w = Math.max(260, Math.min(r.width - 220 - 260, m.clientX - r.left - 220)); $('main').style.gridTemplateColumns = '220px ' + w + 'px 6px minmax(0,1fr)'; cm.refresh(); }; };
grip.onpointerup = () => { grip.onpointermove = null; };
matchMedia('(max-width:860px)').addEventListener('change', () => { $('main').style.gridTemplateColumns = ''; });

/* ---------- start ---------- */
const SAMPLE = `\\documentclass[11pt,a4paper]{article}
\\usepackage[utf8]{inputenc}
\\usepackage[T1]{fontenc}
\\usepackage[spanish]{babel}
\\usepackage{lmodern,amsmath,booktabs}
\\usepackage[margin=2.5cm]{geometry}

\\title{Documento de ejemplo}
\\author{Tu nombre}
\\date{\\today}

\\begin{document}
\\maketitle

\\section{Pruébalo}
Cambia esta frase y mira el PDF de la derecha: se actualiza solo.

\\begin{equation}
  \\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}
\\end{equation}

\\begin{table}[h]
  \\centering
  \\begin{tabular}{lr}
    \\toprule
    Concepto & Valor \\\\
    \\midrule
    Primero & 1,5 \\\\
    Segundo & 2,0 \\\\
    \\bottomrule
  \\end{tabular}
  \\caption{Una tabla de ejemplo}
\\end{table}

\\end{document}
`;
const sample = () => create('Ejemplo', new Map([['main.tex', { text: SAMPLE }]]), 'main.tex', true, true);
try { if (localStorage.getItem('live') === '0') $('#live').checked = false; } catch (e) {}
startWorker();
try { idb = await open(); navigator.storage?.persist?.().catch(() => {}); } catch (e) { idb = null; }
projects = await tx('projects', 'readonly', s => s.getAll()) || [];
let last; try { last = localStorage.getItem('last'); } catch (e) {}
const first = projects.find(p => p.id === last) || projects.slice().sort((a, b) => b.updated - a.updated)[0];
if (first) await openProject(first.id); else await sample();
