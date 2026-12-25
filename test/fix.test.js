const test = require('node:test');
const assert = require('node:assert/strict');
const { buildFix, addPythonOsImport } = require('../src/core/secretFix');
const { findInText } = require('../src/agents/scannerAgent');
const { fakeAwsKey } = require('../src/demo/generator');

const KEY = 'uji', AWS = fakeAwsKey();
function fix(file, text, gitignore = '') {
  const [hit] = findInText(text, KEY);
  assert.ok(hit, 'teks uji harus memuat secret');
  return buildFix({ file, text, gitignore }, hit.fingerprint, KEY);
}
const content = (...a) => { const f = fix(...a); assert.ok(f.changes, f.reason); return f.changes[0].content; };

test('Python: nilai diganti dan import os ditambahkan sekali', () => {
  assert.equal(content('config.py', `AWS_ACCESS_KEY_ID = "${AWS}"\n`), 'import os\nAWS_ACCESS_KEY_ID = os.environ["AWS_ACCESS_KEY_ID"]\n');
  assert.equal(content('a.py', `import sys, os\nk = '${AWS}'\n`), 'import sys, os\nk = os.environ["AWS_ACCESS_KEY_ID"]\n');
  assert.equal(content('a.py', `apiKey = "${AWS}"\r\n`), 'import os\r\napiKey = os.environ["API_KEY"]\r\n');
});

test('import os diletakkan setelah shebang, docstring, dan __future__', () => {
  assert.equal(addPythonOsImport('#!/usr/bin/python\n"""Judul\nisi\n"""\nfrom __future__ import annotations\nimport sys\n'),
    '#!/usr/bin/python\n"""Judul\nisi\n"""\nfrom __future__ import annotations\nimport os\nimport sys\n');
  assert.equal(addPythonOsImport('"""satu baris"""\nx = 1\n'), '"""satu baris"""\nimport os\nx = 1\n');
  assert.equal(addPythonOsImport('import os.path\n'), 'import os\nimport os.path\n');
});

test('JS: string diganti utuh, termasuk URL database', () => {
  assert.equal(content('a.js', `const awsKey = '${AWS}'; // it's\n`), "const awsKey = process.env.AWS_KEY; // it's\n");
  assert.equal(content('db.ts', 'const url = "postgres://admin:' + 'r4h4s1a@db:5432/app";\n'), 'const url = process.env.DATABASE_URL;\n');
  assert.equal(content('a.js', `f("${AWS}", "${AWS}")`), 'f(process.env.AWS_ACCESS_KEY_ID, process.env.AWS_ACCESS_KEY_ID)');
});

test('.env dihapus dan masuk .gitignore; .env.example hanya dikosongkan', () => {
  assert.deepEqual(fix('app/.env', `K=${AWS}\n`, 'node_modules').changes,
    [{ path: 'app/.env', content: null }, { path: '.gitignore', content: 'node_modules\n/app/.env\n' }]);
  assert.equal(content('.env.example', `K=${AWS}\nB=1\n`), 'K=\nB=1\n');
});

test('kasus yang tidak aman diserahkan ke manusia', () => {
  const cases = { 'a.yml': `k: "${AWS}"`, 'b.js': `{ "${AWS}": 1 }`, 'c.jsx': `<A k="${AWS}" />`, 'd.js': `x = "kunci ${AWS} saya"`,
    'e.py': `x = f"${AWS}"`, 'f.py': `x = """${AWS}"""`, 'g.js': `// ${AWS}` };
  for (const [file, text] of Object.entries(cases)) assert.ok(fix(file, text).reason, file);
});

test('secret yang sudah hilang dilaporkan', () => {
  const [hit] = findInText(AWS, KEY);
  assert.deepEqual(buildFix({ file: 'a.py', text: 'x = 1\n' }, hit.fingerprint, KEY), { gone: true });
});

test('dua key berbeda tidak digabung ke satu nama variabel', () => {
  const other = fakeAwsKey();
  assert.match(fix('a.py', `dev = "${AWS}"\nprod = "${other}"\n`).reason, /sudah dipakai/);
  assert.match(fix('a.py', `a = os.environ["AWS_ACCESS_KEY_ID"]\nb = "${AWS}"\n`).reason, /sudah dipakai/);
  // Nama yang memang berbeda tetap diperbaiki otomatis.
  assert.equal(content('a.js', `const devKey = "${AWS}";\nconst prodKey = "${other}";`), `const devKey = process.env.DEV_KEY;\nconst prodKey = "${other}";`);
});
