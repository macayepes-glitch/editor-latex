/* LaTeX engine: runs TeX Live 2026 (BusyTeX, WebAssembly) in a Web Worker.
   The TeX tree is split into 2 MiB pieces (tl/N.bin, gzip). The "core" pieces are fetched at start;
   any other piece is fetched the moment TeX opens a file inside it.
   Engine: github.com/TeXlyre/texlyre-busytex (AGPL-3.0), derived from github.com/busytex/busytex (MIT). */
importScripts('vendor/fflate.js', 'vendor/busytex.js');

const ROOT = '/home/web_user/project';
const HEADER = 2 ** 26;
const FMT = '/texlive/texmf-dist/texmf-var/web2c/';
const ENGINES = {
  pdflatex: ['pdflatex', '--fmt', FMT + 'pdftex/pdflatex.fmt'],
  xelatex: ['xelatex', '--no-pdf', '--fmt', FMT + 'xetex/xelatex.fmt'],
  lualatex: ['luahblatex', '--nosocket', '--fmt', FMT + 'luahbtex/luahblatex.fmt'],
};
const post = (m, t) => postMessage(m, t || []);
let M, FS, header, meta, opened = new Set(), netFail = '';
const segs = new Map();

async function bytes(url, tick) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(url + ' (' + r.status + ')');
  const parts = []; let n = 0;
  const rd = r.body.getReader();
  for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); n += value.length; tick && tick(value.length); }
  const out = new Uint8Array(n); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
// A server may already have undone the gzip layer: look at the first two bytes.
const unzip = b => (b[0] === 0x1f && b[1] === 0x8b) ? fflate.gunzipSync(b) : b;

function segment(i) {
  let s = segs.get(i);
  if (s) return s;
  for (let k = 0; k < 3 && !s; k++) {
    try {
      const x = new XMLHttpRequest();
      x.open('GET', 'tl/' + i + '.bin', false);
      x.responseType = 'arraybuffer';
      x.send();
      if (x.status === 200 && x.response) s = unzip(new Uint8Array(x.response));
    } catch (e) { netFail = String(e); }
  }
  if (!s) { netFail = netFail || 'tl/' + i; throw new FS.ErrnoError(29); }
  netFail = '';
  segs.set(i, s);
  post({ type: 'fetched', n: segs.size });
  return s;
}

function mountTree() {
  const LZ4 = M.LZ4, nodes = [];
  LZ4.init();
  LZ4.stream_ops.read = (stream, buffer, offset, length, position) => {
    const c = stream.node.contents;
    length = Math.min(length, c.end - c.start - position);
    if (length <= 0) return 0;
    if (!c.seen) { c.seen = 1; opened.add(c.path); }
    let done = 0;
    while (done < length) {
      const at = c.start + position + done, i = Math.floor(at / meta.seg), o = at - i * meta.seg;
      const part = segment(i).subarray(o, Math.min(meta.seg, o + length - done));
      buffer.set(part, offset + done);
      done += part.length;
    }
    return length;
  };
  const f = meta.files; let at = 0;
  for (let k = 0; k < f.length; k += 3) {
    const d = f[k], dir = meta.dirs[d], size = f[k + 2];
    if (!nodes[d]) { FS.createPath('/', dir.slice(1), true, true); nodes[d] = FS.lookupPath(dir).node; }
    LZ4.createNode(nodes[d], f[k + 1], LZ4.FILE_MODE, 0, { start: at, end: at + size, path: dir + '/' + f[k + 1] });
    at += size;
  }
  // fixed folder dates, so that the ready-made font cache in /texlive/fccache stays valid
  for (const dir of meta.dirs) for (let p = dir; p.length > 1; p = p.slice(0, p.lastIndexOf('/')) || '/') {
    const n = FS.lookupPath(p).node; if (n.mtime === 17e11) break; n.atime = n.mtime = n.ctime = 17e11;
  }
}

async function boot() {
  let got = 0, total = 13e6;
  const tick = n => { got += n; post({ type: 'progress', got, total }); };
  const [m, wasm] = await Promise.all([bytes('tl/meta.bin', tick), bytes('vendor/busytex.wasm.bin', tick).then(b => WebAssembly.compile(unzip(b))),
    // the pieces every document needs
    (async () => {
      const mm = JSON.parse(new TextDecoder().decode(unzip(await bytes('tl/meta.bin'))));
      total += mm.coreSizes.reduce((a, b) => a + b, 0);
      let i = 0;
      const lane = async () => { while (i < mm.core) { const k = i++; segs.set(k, unzip(await bytes('tl/' + k + '.bin', tick))); } };
      await Promise.all([lane(), lane(), lane(), lane(), lane(), lane()]);
    })()]);
  meta = JSON.parse(new TextDecoder().decode(unzip(m)));
  post({ type: 'progress', got: total, total });
  const Module = {
    thisProgram: '/bin/busytex', noInitialRun: true, out: '',
    preRun: [() => {
      M = Module; FS = Module.FS;
      const dist = '/texlive/texmf-dist:/texmf/texmf-dist', v = '/texlive/texmf-dist/texmf-var';
      Object.assign(Module.ENV, { TEXMFDIST: dist, TEXMFVAR: v, TEXMFCACHE: v, TEXMFCNF: '/texlive/texmf-dist/web2c', TEXMFLOG: '/tmp/texmf.log',
        FONTCONFIG_PATH: '/texlive', FONTCONFIG_FILE: '/texlive/fonts.conf', ICU_DATA: '/texlive/', TEXLIVE_REMOTE_ENDPOINT: '', max_print_line: '2000' });
      mountTree();
      FS.mkdirTree(ROOT);
    }],
    instantiateWasm(imports, ok) { WebAssembly.instantiate(wasm, imports).then(i => ok(i)); return {}; },
    print(t) { Module.out += t + '\n'; }, printErr(t) { Module.out += t + '\n'; }, setStatus() {},
  };
  M = await busytex(Module);
  FS = M.FS;
  header = Uint8Array.from(M.HEAPU8.subarray(0, HEADER));
  post({ type: 'ready' });
}

const has = p => FS.analyzePath(p).exists;
const text = p => has(p) ? new TextDecoder().decode(FS.readFile(p)) : '';
function run(args) {
  M.out = '';
  const before = new Set(FS.streams.filter(Boolean).map(s => s.fd));
  let code;
  try { code = M.callMain([...args]); M._flush_streams(); }
  catch (e) { code = typeof e.status === 'number' ? e.status : 99; M.out += '\n' + e; }
  finally { for (const s of FS.streams) if (s && !before.has(s.fd)) { try { FS.close(s); } catch (e) {} } }
  M.HEAPU8.fill(0); M.HEAPU8.set(header);
  return { code, out: M.out };
}
function hash(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = (h * 33 ^ s.charCodeAt(i)) | 0; return h + ':' + s.length; }

let biberParts, biberData, state = {};
// biber.js downloads its own data file: hand it the copy that is already unpacked
const netFetch = self.fetch.bind(self);
self.fetch = (u, o) => u === 'biber.data' && biberData ? Promise.resolve(new Response(biberData)) : netFetch(u, o);
async function runBiber(job, bibs) {
  if (!biberParts) {
    post({ type: 'status', key: 'biber' });
    importScripts('biber/biber.js');
    biberParts = Promise.all([bytes('biber/biber.wasm.bin').then(b => WebAssembly.compile(unzip(b))), bytes('biber/biber.data.bin').then(unzip)]);
    biberParts.catch(() => { biberParts = null; });
  }
  const [wasm, data] = await biberParts; biberData = data;
  let out = '';
  const B = await biber({
    noInitialRun: true, print: t => out += t + '\n', printErr: t => out += t + '\n', locateFile: p => p,
    instantiateWasm(im, ok) { WebAssembly.instantiate(wasm, im).then(i => ok(i)); return {}; },
  });
  const w = '/home/web_user/biber/';
  B.FS.chdir(w);
  B.FS.writeFile(w + job + '.bcf', FS.readFile(job + '.bcf'));
  for (const b of bibs) {
    const full = w + b;
    B.FS.mkdirTree(full.slice(0, full.lastIndexOf('/')));
    B.FS.writeFile(full, FS.readFile(b));
  }
  let code = 0;
  try { code = B.callMain(['/opt/perl-wasm/bin/biber', '--output-format=bbl', '--outfile=' + job + '.bbl', '--nolog', job + '.bcf']); }
  catch (e) { code = typeof e.status === 'number' ? e.status : 1; }
  if (B.FS.analyzePath(w + job + '.bbl').exists) FS.writeFile(job + '.bbl', B.FS.readFile(w + job + '.bbl'));
  return { code, out };
}

function sync({ reset, write, remove }) {
  const wipe = d => { for (const n of FS.readdir(d)) if (n !== '.' && n !== '..') { const p = d + '/' + n; if (FS.isDir(FS.stat(p).mode)) { wipe(p); FS.rmdir(p); } else FS.unlink(p); } };
  FS.chdir('/');
  if (reset) { wipe(ROOT); state = {}; }
  for (const p of remove || []) if (has(ROOT + '/' + p)) FS.unlink(ROOT + '/' + p);
  for (const { path, data } of write || []) {
    const full = ROOT + '/' + path;
    FS.mkdirTree(full.slice(0, full.lastIndexOf('/')));
    FS.writeFile(full, data);
  }
}

// XeLaTeX looks through the fonts on its first run: get those pieces side by side, not one by one
async function warm() {
  let i = meta.xe[0];
  post({ type: 'status', key: 'fonts' });
  const lane = async () => { while (i < meta.xe[1]) { const k = i++; if (!segs.has(k)) segs.set(k, unzip(await bytes('tl/' + k + '.bin'))); } };
  await Promise.all(Array.from({ length: 8 }, lane));
}

async function compile({ main, engine }) {
  if (engine === 'xelatex' && !warm.done) { try { await warm(); warm.done = true; } catch (e) {} }
  const t0 = performance.now();
  const slash = main.lastIndexOf('/'), dir = slash < 0 ? '' : main.slice(0, slash), file = main.slice(slash + 1);
  const job = file.replace(/\.tex$/i, '');
  FS.chdir(ROOT + (dir ? '/' + dir : ''));
  // \include{sub/file} writes sub/file.aux, which needs the folder to exist beside the main file: it does, files keep their folders.
  if (state.key !== main + engine) {
    state = { key: main + engine };
    for (const x of ['aux', 'toc', 'lof', 'lot', 'out', 'bbl', 'bcf', 'ind', 'nav', 'snm']) if (has(job + '.' + x) && !(x === 'bbl')) FS.unlink(job + '.' + x);
  }
  const cmd = [...ENGINES[engine], '-synctex=1', '--no-shell-escape', '--interaction=nonstopmode', '--file-line-error', file];
  const aux = () => ['aux', 'toc', 'lof', 'lot', 'out', 'nav', 'bbl', 'ind', 'gls', 'acr', 'nls', 'loa', 'lol'].map(x => hash(text(job + '.' + x))).join();
  let passes = 0, tool = '', r, before;
  const tex = () => {
    passes++; post({ type: 'status', key: 'tex', pass: passes });
    if (has(job + '.pdf')) FS.unlink(job + '.pdf');
    before = aux(); r = run(cmd); return aux() !== before;
  };
  let again = tex();
  const bibs = [];
  const walk = (d, pre) => { for (const n of FS.readdir(d)) { if (n === '.' || n === '..') continue; const p = d + '/' + n; if (FS.isDir(FS.stat(p).mode)) walk(p, pre + n + '/'); else if (/\.bib$/i.test(n)) bibs.push(pre + n); } };
  walk('.', '');
  // bibliography: only when citations or .bib files changed
  const a = text(job + '.aux'), bcf = text(job + '.bcf');
  const bibText = () => bibs.map(b => hash(text(b))).join();
  if (bcf) {
    const k = hash(bcf) + bibText();
    if (k !== state.bib) { const b = await runBiber(job, bibs); FS.chdir(ROOT + (dir ? '/' + dir : '')); tool += b.out; state.bib = b.code ? '' : k; again = true; }
  } else if (/\\bibdata\{/.test(a)) {
    const all = a + [...a.matchAll(/\\@input\{(.+?)\}/g)].map(m => text(m[1])).join('');
    const k = hash(all.split('\n').filter(l => /^\\(citation|bibdata|bibstyle)/.test(l)).join()) + bibText();
    if (k !== state.bib) { post({ type: 'status', key: 'bib' }); const b = run(['bibtex8', '--8bit', job + '.aux']); tool += b.out; state.bib = k; again = true; }
  }
  // index, glossaries, nomenclature
  for (const [src, args] of [['idx', [job + '.idx']], ['glo', ['-s', job + '.ist', '-t', job + '.glg', '-o', job + '.gls', job + '.glo']],
    ['acn', ['-s', job + '.ist', '-t', job + '.alg', '-o', job + '.acr', job + '.acn']], ['nlo', ['-s', 'nomencl.ist', '-o', job + '.nls', job + '.nlo']]]) {
    const s = text(job + '.' + src);
    if (!s.trim() || (args[0] === '-s' && args[1] !== 'nomencl.ist' && !has(args[1]))) continue;
    const k = hash(s);
    if (state[src] !== k) { const b = run(['makeindex', ...args]); tool += b.out; state[src] = k; again = true; }
  }
  while (again && passes < 5) again = tex();
  if (engine === 'xelatex' && has(job + '.xdv')) {
    post({ type: 'status', key: 'pdf' });
    const d = run(['xdvipdfmx', '-o', job + '.pdf', job + '.xdv']); if (d.code) tool += d.out;
    FS.unlink(job + '.xdv');
  }
  const pdf = has(job + '.pdf') ? FS.readFile(job + '.pdf') : null;
  const sync = has(job + '.synctex.gz') ? FS.readFile(job + '.synctex.gz') : null;
  const log = text(job + '.log') || r.out;
  const msg = { type: 'done', pdf: pdf && pdf.length ? pdf : null, sync, log, tool, code: r.code, passes, ms: performance.now() - t0, net: netFail, root: ROOT + (dir ? '/' + dir : '') };
  post(msg, [pdf && pdf.length ? pdf.buffer : null, sync && sync.buffer].filter(Boolean));
}

let chain = boot().catch(e => { post({ type: 'fatal', message: String(e && e.message || e) }); throw e; });
onmessage = ({ data }) => {
  chain = chain.then(async () => {
    if (data.type === 'compile') { sync(data); await compile(data); }
    else if (data.type === 'opened') post({ type: 'opened', files: [...opened] });
  }).catch(e => post({ type: 'crash', message: String(e && e.stack || e) }));
};
