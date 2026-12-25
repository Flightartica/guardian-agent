// Antrean push persisten: GitHub dijawab segera, diff diambil setelahnya, dan restart tidak menghilangkan push.
class PushQueue {
  constructor({ repo, github, coordinator, retryDelays = [2000, 10000, 30000], onDone = () => {}, onError = console.error }) {
    Object.assign(this, { repo, github, coordinator, retryDelays, onDone, onError });
    this.running = null;
    this.stopped = false;
  }

  add(id, job) {
    if (this.repo.addPushJob(id, job, Date.now())) this.run();
  }

  resume() {
    this.repo.requeueFailedPushJobs();
    this.run();
  }

  run() {
    this.running ??= this.drain().finally(() => {
      this.running = null;
      if (!this.stopped && this.repo.nextPushJob()) this.run(); // push yang datang tepat saat antrean selesai
    });
  }

  async drain() {
    let row;
    while (!this.stopped && (row = this.repo.nextPushJob())) {
      const ok = await this.attempt(row);
      if (this.stopped) return;
      this.repo.finishPushJob(row.id, ok ? 'done' : 'failed');
      this.onDone();
    }
  }

  async attempt(row) {
    for (let i = 0; !this.stopped; i++) {
      try { await this.process(row); return true; } catch (err) {
        if (this.stopped) return false;
        // Hanya status dan pesan; objek error Octokit memuat header permintaan.
        this.onError(`Push ${row.id} gagal diproses (${err.status || err.name}): ${err.message}`);
        if (i >= this.retryDelays.length) return false;
        await new Promise(done => { this.wake = done; this.timer = setTimeout(done, this.retryDelays[i]); });
      }
    }
    return false;
  }

  // Tiap commit dipindai sendiri: secret yang ditambah lalu dihapus dalam satu push tetap ketahuan.
  async process(row) {
    const { repo, branch, commits } = JSON.parse(row.job_json);
    for (const c of commits) {
      if (this.repo.isFixCommit(c.sha)) continue; // commit buatan Guardian sendiri
      const files = await this.github.commitFiles(repo, c.sha);
      if (this.stopped) return;
      this.coordinator.handlePush({ deliveryId: `${row.id}:${c.sha}`, repo, sha: c.sha, author: c.author, branch, files, receivedAt: row.received_at });
    }
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.wake?.();
    await this.running;
  }
}

module.exports = { PushQueue };
