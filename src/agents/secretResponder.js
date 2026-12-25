const { buildFix } = require('../core/secretFix');

const code = s => '`' + String(s).replace(/[`\r\n]/g, '') + '`';
// Potongan fingerprint mencegah bentrok nama saat database dibuat ulang dan ID mulai lagi dari 1.
const fixBranch = incident => `fix/secret-leak-${incident.id}-${incident.fingerprint.slice(0, 8)}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Aksi nyata di GitHub. Setiap langkah memeriksa hasil sebelumnya, sehingga aman diulang setelah crash.
class SecretResponder {
  constructor({ github, repo, key, projectId, retryDelays = [2000, 8000] }) {
    Object.assign(this, { github, repo, key, projectId, retryDelays });
  }

  // Selalu mengembalikan perubahan status insiden; tidak pernah melempar error.
  async handle(incidentId) {
    for (let i = 0; ; i++) {
      try { return await this.attempt(this.repo.incident(incidentId)); } catch (err) {
        const temporary = !err.status || err.status >= 500 || err.status === 409 || err.status === 429;
        if (!temporary || i >= this.retryDelays.length) return { status: 'gagal', note: `GitHub: ${err.message} (${err.status || err.name})`.slice(0, 300) };
        await sleep(this.retryDelays[i]);
      }
    }
  }

  async attempt(incident) {
    const { repo_full_name: name } = this.repo.project(incident.project_id);
    const branch = fixBranch(incident);
    let { pr_url: prUrl, issue_url: issueUrl } = incident, note = null;

    if (!prUrl) {
      const pull = await this.github.findPull(name, branch);
      const result = pull ? { prUrl: pull } : await this.openPull(name, branch, incident);
      prUrl = result.prUrl || null;
      note = result.note || null;
      if (prUrl) this.repo.updateIncident(incident.id, { pr_url: prUrl });
    }
    if (!issueUrl) {
      const marker = `<!-- guardian:${branch} -->`;
      try {
        issueUrl = await this.github.findIssue(name, marker) || await this.github.createIssue(name, {
          title: `Rotasi ${incident.label} yang bocor (insiden #${incident.id})`, body: this.issueBody(incident, prUrl, note, marker)
        });
        this.repo.updateIncident(incident.id, { issue_url: issueUrl });
      } catch (err) {
        if (err.status !== 410) throw err; // 410: fitur Issues dimatikan di repo ini
        note = [note, 'Issue tidak dibuat karena fitur Issues dimatikan di repo ini.'].filter(Boolean).join(' ');
      }
    }
    return { status: prUrl ? 'menunggu_merge' : 'perlu_manual', note };
  }

  async openPull(name, branch, incident) {
    const base = await this.github.snapshot(name, incident.branch);
    if (!base) return { note: 'Branch asal sudah tidak ada, jadi PR tidak dibuat.' };
    const fix = await this.plan(name, base, incident);
    if (!fix.changes) return { note: fix.note };
    // Commit dibuat utuh sebelum branch muncul. Branch yang sudah ada berarti perbaikannya sudah lengkap.
    if (!await this.github.branchExists(name, branch)) {
      const sha = await this.github.createCommit(name, base, fix.changes, `Hapus ${incident.label} dari ${incident.file_path}`);
      this.repo.updateIncident(incident.id, { fix_sha: sha }); // dicatat sebelum webhook untuk branch ini bisa datang
      await this.github.createBranch(name, branch, sha);
    }
    return { prUrl: await this.github.createPull(name, { base: base.branch, head: branch,
      title: `Hapus ${incident.label} dari kode (insiden #${incident.id})`, body: this.pullBody(incident, fix) }) };
  }

  // Hanya membaca: menghitung perubahan terhadap isi branch saat ini, bukan commit lama.
  async plan(name, base, incident) {
    const entry = base.entries.get(incident.file_path);
    const gone = { note: 'Secret sudah tidak ada di branch ini, tetapi masih ada di riwayat Git.' };
    if (!entry) return gone;
    const text = await this.github.readText(name, entry);
    if (text === null) return { note: 'File ini bukan teks UTF-8 biasa, jadi perlu diperbaiki manual.' };
    const ignore = base.entries.get('.gitignore');
    const gitignore = ignore ? await this.github.readText(name, ignore) : '';
    if (gitignore === null) return { note: 'File .gitignore tidak bisa dibaca, jadi perlu diperbaiki manual.' };
    const fix = buildFix({ file: incident.file_path, text, gitignore }, incident.fingerprint, this.key);
    return fix.gone ? gone : fix.reason ? { note: fix.reason } : fix;
  }

  pullBody(incident, fix) {
    const lines = [`${incident.label} ditemukan di ${code(incident.file_path)} baris ${incident.line} pada commit ${incident.commit_sha.slice(0, 7)}.`, ''];
    if (fix.removed) lines.push(`PR ini menghapus ${code(incident.file_path)} dari Git dan menambahkannya ke \`.gitignore\`.`, '',
      '**Sebelum merge:** simpan salinan file itu di luar repo. `git pull` setelah merge akan menghapusnya dari komputer setiap anggota.');
    else if (fix.names.length) lines.push(`PR ini mengganti nilainya dengan variabel lingkungan ${fix.names.map(code).join(', ')}.`, '',
      '**Sebelum merge:** isi variabel itu di setiap tempat kode ini dijalankan.');
    else lines.push('PR ini mengosongkan nilainya dari file contoh.');
    lines.push('', '**Key tetap harus dirotasi.** Nilai lama masih ada di riwayat Git walau PR ini di-merge.');
    return lines.join('\n');
  }

  issueBody(incident, prUrl, note, marker) {
    return [`${incident.label} bocor di ${code(incident.file_path)} baris ${incident.line}, commit ${incident.commit_sha.slice(0, 7)}.`, '',
      '- [ ] Cabut key lama di layanan asalnya', '- [ ] Buat key baru dan simpan di luar Git',
      prUrl ? `- [ ] Tinjau dan merge ${prUrl}` : '- [ ] Hapus nilainya dari kode secara manual',
      '- [ ] Periksa log pemakaian key lama', ...(note ? ['', note] : []), '',
      'Nilai lama tetap ada di riwayat Git, jadi menghapusnya dari kode saja tidak cukup.', '', marker].join('\n');
  }
}

module.exports = { SecretResponder, fixBranch };
