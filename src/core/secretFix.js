const path = require('node:path').posix;
const { findInText } = require('../agents/scannerAgent');

const DEFAULT_NAMES = { 'aws-access-key': 'AWS_ACCESS_KEY_ID', 'openai-key': 'OPENAI_API_KEY', 'github-token': 'GITHUB_TOKEN',
  'db-url': 'DATABASE_URL', generic: 'APP_SECRET' };
const JS = /\.(js|cjs|mjs|jsx|ts|cts|mts|tsx)$/i;
const isTemplate = name => /^\.env\.(example|sample|template)$/i.test(name);
const isEnvFile = name => /^\.env(\..+)?$/i.test(name) && !isTemplate(name);

// Literal string dalam satu baris: { start, end } mencakup tanda kutipnya.
function literals(line) {
  const out = [];
  for (let i = 0; i < line.length; i++) {
    const quote = line[i];
    if (!`'"\``.includes(quote)) continue;
    let j = i + 1;
    while (j < line.length && line[j] !== quote) j += line[j] === '\\' ? 2 : 1;
    if (j >= line.length) break;
    out.push({ start: i, end: j + 1, quote });
    i = j;
  }
  return out;
}

// Pakai nama variabel aslinya jika jelas menunjuk kredensial, selain itu nama baku per jenis secret.
function envName(before, rule) {
  const m = /([A-Za-z_]\w*)["']?\s*[:=]\s*$/.exec(before);
  if (m && /key|secret|token|pass|pwd|credential|_url$/i.test(m[1])) return m[1].replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
  return DEFAULT_NAMES[rule];
}

// Mengganti seluruh literal yang memuat secret. null jika tidak bisa dilakukan dengan aman.
function replaceInLine(line, hit, isJs, jsx) {
  const lit = literals(line).find(l => l.start < hit.start && hit.end < l.end);
  if (!lit) return null;
  const content = line.slice(lit.start + 1, lit.end - 1);
  const whole = lit.start + 1 === hit.start && lit.end - 1 === hit.end;
  if (!whole && !(hit.rule === 'db-url' && /^[a-z+]+:\/\/\S+$/i.test(content))) return null;
  const before = line.slice(0, lit.start), after = line.slice(lit.end);
  const name = envName(before, hit.rule);
  if (!name) return null;
  if (isJs) {
    // Kunci objek dan atribut JSX tidak bisa diganti begitu saja dengan ekspresi.
    if (/^\s*:/.test(after) || (jsx && before.endsWith('=')) || content.includes('${')) return null;
    return { line: `${before}process.env.${name}${after}`, name };
  }
  // Awalan f/b/r dan kutip tiga di Python butuh penanganan manusia.
  if (lit.quote === '`' || /[A-Za-z0-9_'"]$/.test(before) || /^['"]/.test(after)) return null;
  return { line: `${before}os.environ["${name}"]${after}`, name };
}

function addPythonOsImport(text) {
  if (/^import\s+(?:[\w.]+\s*,\s*)*os\s*(?:,|;|#|\r?$)/m.test(text)) return text;
  const lines = text.split('\n'), eol = text.includes('\r\n') ? '\r' : '';
  let i = 0;
  const skipBlank = () => { while (i < lines.length && /^\s*(#.*)?$/.test(lines[i])) i++; };
  while (i < lines.length && lines[i].startsWith('#')) i++; // shebang dan encoding harus tetap paling atas
  const top = i;
  skipBlank();
  let at = top;
  const doc = /^[rRuU]?("""|''')/.exec(lines[i] || '');
  if (doc) {
    if (!lines[i].slice(doc[0].length).includes(doc[1])) { i++; while (i < lines.length && !lines[i].includes(doc[1])) i++; }
    at = ++i;
    skipBlank();
  } else if (/^["']/.test(lines[i] || '')) { at = ++i; skipBlank(); }
  while (/^from\s+__future__\s+import\b/.test(lines[i] || '')) {
    if (lines[i].includes('(')) while (i < lines.length && !lines[i].includes(')')) i++;
    at = ++i;
    skipBlank();
  }
  lines.splice(at, 0, 'import os' + eol);
  return lines.join('\n');
}

function ignoreFile(gitignore, file) {
  const entry = '/' + file, text = gitignore || '';
  if (text.split(/\r?\n/).some(l => l.trim() === entry)) return text;
  return `${text}${text && !text.endsWith('\n') ? '\n' : ''}${entry}\n`;
}

// true jika nama itu sudah dipakai untuk nilai lain di file ini; menggabungkannya akan merusak program diam-diam.
function nameTaken(text, name, others) {
  if (new RegExp(`process\\.env\\.${name}\\b|(?:environ(?:\\.get\\(|\\[)|getenv\\()\\s*["']${name}["']`).test(text)) return true;
  const lines = text.split('\n');
  return others.some(h => {
    const line = lines[h.line - 1], lit = literals(line).find(l => l.start < h.start && h.end < l.end);
    return lit && envName(line.slice(0, lit.start), h.rule) === name;
  });
}

// Hasil: { changes: [{ path, content }], names } (content null = hapus), atau { gone: true }, atau { reason }.
function buildFix({ file, text, gitignore }, fingerprint, key) {
  const all = findInText(text, key), hits = all.filter(h => h.fingerprint === fingerprint);
  if (!hits.length) return { gone: true };
  const base = path.basename(file);
  if (isEnvFile(base)) {
    return { removed: true, names: [], changes: [{ path: file, content: null }, { path: '.gitignore', content: ignoreFile(gitignore, file) }] };
  }
  const isJs = JS.test(base), isPy = /\.pyw?$/i.test(base);
  if (!isJs && !isPy && !isTemplate(base)) return { reason: 'Format file ini belum bisa diperbaiki otomatis.' };

  const lines = text.split('\n'), names = new Set();
  // Dari kanan ke kiri agar posisi temuan lain di baris yang sama tidak bergeser.
  for (const h of hits.sort((a, b) => b.line - a.line || b.start - a.start)) {
    const line = lines[h.line - 1];
    if (isTemplate(base)) { lines[h.line - 1] = line.slice(0, h.start) + line.slice(h.end); continue; }
    const r = replaceInLine(line, h, isJs, /x$/i.test(base));
    if (!r) return { reason: 'Penulisan secret di baris ini terlalu rumit untuk diganti otomatis.' };
    lines[h.line - 1] = r.line;
    names.add(r.name);
  }
  const others = all.filter(h => h.fingerprint !== fingerprint);
  if ([...names].some(n => nameTaken(text, n, others))) {
    return { reason: 'Nama variabel lingkungannya sudah dipakai untuk nilai lain di file ini, jadi perlu dipilih manual.' };
  }
  let content = lines.join('\n');
  if (isPy) content = addPythonOsImport(content);
  if (findInText(content, key).some(h => h.fingerprint === fingerprint)) return { reason: 'Secret masih terdeteksi setelah penggantian.' };
  return { names: [...names], changes: [{ path: file, content }] };
}

module.exports = { buildFix, addPythonOsImport };
