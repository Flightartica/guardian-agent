// Satu responder dengan antreannya sendiri. `execute(agent, task)` melakukan pekerjaannya (dry-run atau nyata).
class ResponderAgent {
  constructor({ id, skill }, { maxQueue, workUnitMs, execute, onStart, onFinish }) {
    Object.assign(this, { id, skill, maxQueue, workUnitMs, execute, onStart, onFinish });
    this.current = null;
    this.queue = [];
    this.done = 0;
    this.stopped = false;
    this.running = Promise.resolve();
  }

  get full() { return this.queue.length + (this.current ? 1 : 0) >= this.maxQueue + 1; }

  // Sisa pekerjaan dalam satuan yang sama dengan tawaran (unit kerja / keahlian).
  load() {
    let total = this.queue.reduce((sum, t) => sum + t.work / this.skill[t.type], 0);
    if (this.current) total += Math.max(0, this.current.endsAt - Date.now()) / this.workUnitMs;
    return total;
  }

  participant(type) { return { id: this.id, full: this.full, load: this.load(), skill: this.skill[type] }; }

  assign(task) {
    this.queue.push(task);
    if (!this.current) this.next();
  }

  next() {
    if (this.stopped) return;
    const task = this.queue.shift();
    if (!task) return;
    const startedAt = Date.now();
    this.current = { ...task, startedAt, endsAt: startedAt + this.duration(task) }; // perkiraan untuk aksi nyata
    this.onStart(this, task);
    this.running = this.execute(this, task).then(result => {
      if (!result) return; // dihentikan sebelum selesai; dilelang ulang saat restart
      this.current = null;
      this.done++;
      this.next();
      this.onFinish(this, task, result);
    });
  }

  duration(task) { return task.work / this.skill[task.type] * this.workUnitMs; }

  // Menunggu selama lama kerja; false jika responder dihentikan lebih dulu.
  simulate(task) {
    return new Promise(done => {
      this.cancel = () => done(false);
      this.timer = setTimeout(() => done(true), this.duration(task));
    });
  }

  view() {
    return { id: this.id, skill: this.skill, full: this.full, done: this.done, queue: this.queue.map(t => t.incidentId),
      current: this.current && { incidentId: this.current.incidentId, startedAt: this.current.startedAt, endsAt: this.current.endsAt } };
  }

  // Aksi nyata yang sedang berjalan ditunggu sampai hasilnya tercatat.
  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.cancel?.();
    return this.running;
  }
}

module.exports = { ResponderAgent };
