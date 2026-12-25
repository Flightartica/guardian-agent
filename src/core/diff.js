// Mengambil baris yang ditambahkan dari patch unified diff (format field `patch` GitHub API).
function addedLines(patch) {
  const out = [];
  let line = 0;
  for (const raw of patch.split('\n')) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) line = Number(hunk[1]);
    else if (raw.startsWith('+')) out.push({ line: line++, text: raw.slice(1) });
    else if (raw.startsWith(' ')) line++;
  }
  return out;
}

// Kebalikannya: seluruh isi file dianggap baris tambahan, agar bisa dipindai dengan jalur yang sama.
function wholeFilePatch(text) {
  const lines = text.split('\n');
  return `@@ -0,0 +1,${lines.length} @@\n${lines.map(l => '+' + l).join('\n')}`;
}

module.exports = { addedLines, wholeFilePatch };
