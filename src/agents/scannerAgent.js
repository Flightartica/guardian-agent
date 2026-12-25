const { maskSecret, fingerprint } = require('../core/masking');
const { addedLines } = require('../core/diff');

// `group` menunjuk bagian regex yang merupakan nilai secret.
const RULES = [
  { id: 'aws-access-key', label: 'AWS access key', work: 5, minEntropy: 2.5, re: /\b((?:AKIA|ASIA)[0-9A-Z]{16})\b/g },
  { id: 'openai-key', label: 'OpenAI API key', work: 3, minEntropy: 3, re: /\b(sk-(?:proj-)?[A-Za-z0-9_-]{20,})/g },
  { id: 'github-token', label: 'GitHub token', work: 4, minEntropy: 3, re: /\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/g },
  { id: 'db-url', label: 'DB credential', work: 6, minEntropy: 0, full: true,
    re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^\s:@/'"]+:([^\s@'"]+)@/g },
  { id: 'private-key', label: 'Private key', work: 5, minEntropy: 0, full: true, re: /(-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----.*)/g },
  { id: 'generic', label: 'Kredensial generik', work: 4, minEntropy: 3.5, full: true,
    re: /(?:api[_-]?key|secret|token|passw(?:or)?d)["']?\s*[:=]\s*["']?([A-Za-z0-9+/_=-]{20,})/gi }
];

// Hanya nilai secret yang diperiksa, bukan seluruh baris: komentar "example" tidak boleh meloloskan key asli.
const PLACEHOLDER = /EXAMPLE|YOUR[_-]|DUMMY|CHANGE_?ME|PLACEHOLDER|X{6,}|^\$\{|^<.*>$|^password$/i;

function entropy(s) {
  const count = {};
  for (const ch of s) count[ch] = (count[ch] || 0) + 1;
  return Object.values(count).reduce((h, n) => h - (n / s.length) * Math.log2(n / s.length), 0);
}

function scanLine(text, nextText) {
  const hits = [];
  for (const rule of RULES) {
    for (const m of text.matchAll(rule.re)) {
      const value = m[1], start = m.index + m[0].lastIndexOf(value), end = start + value.length;
      if (hits.some(h => start < h.end && h.start < end)) continue;
      if (PLACEHOLDER.test(value) || entropy(value) < rule.minEntropy) continue;
      // Header PEM selalu sama, jadi baris isi berikutnya ikut menentukan identitas key.
      const identity = rule.id === 'private-key' ? `${value}\n${nextText}` : value;
      hits.push({ rule, value, identity, start, end });
    }
  }
  return hits;
}

// Nilai asli secret tidak pernah keluar dari fungsi ini.
function scanFiles(files, key) {
  const found = new Map();
  for (const f of files) {
    if (!f.patch) continue;
    const lines = addedLines(f.patch);
    lines.forEach(({ line, text }, i) => {
      for (const h of scanLine(text, lines[i + 1] ? lines[i + 1].text : '')) {
        const fp = fingerprint(h.identity, key);
        if (found.has(fp)) continue;
        found.set(fp, { rule: h.rule.id, label: h.rule.label, work: h.rule.work, path: f.filename, line,
          masked: maskSecret(h.value, { full: h.rule.full }), fingerprint: fp });
      }
    });
  }
  return [...found.values()];
}

// Posisi setiap secret dalam teks lengkap, tanpa nilai aslinya. `line` mulai dari 1.
function findInText(text, key) {
  const lines = text.split('\n');
  return lines.flatMap((line, i) => scanLine(line, lines[i + 1] || '').map(h => (
    { line: i + 1, start: h.start, end: h.end, rule: h.rule.id, fingerprint: fingerprint(h.identity, key) })));
}

module.exports = { scanFiles, findInText, entropy };
