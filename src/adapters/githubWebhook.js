const crypto = require('node:crypto');
const express = require('express');

function validSignature(body, header, secret) {
  const expected = Buffer.from('sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex'));
  const given = Buffer.from(header || '');
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

// Hanya identitas commit yang disimpan; pesan commit bisa berisi secret sehingga dibuang.
function toJob(payload) {
  return {
    repo: payload.repository.full_name,
    branch: payload.ref?.startsWith('refs/heads/') ? payload.ref.slice('refs/heads/'.length) : null,
    commits: (payload.commits || []).filter(c => c.distinct).map(c => ({ sha: c.id, author: c.author.username || c.author.name }))
  };
}

// Penangan bawaan Express mengirim stack trace berisi path laptop; lewat tunnel itu terbaca publik.
function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);
  const status = err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) console.error(err);
  res.status(status).json({ error: status === 500 ? 'Kesalahan server' : 'Permintaan tidak valid' });
}

// Aplikasi terpisah dari dashboard: hanya port ini yang dibuka lewat tunnel.
function createWebhookApp({ secret, repo, onPush }) {
  const app = express();
  app.disable('x-powered-by');
  app.post('/webhook/github', express.raw({ type: () => true, limit: '25mb' }), (req, res) => {
    if (!Buffer.isBuffer(req.body) || !validSignature(req.body, req.get('x-hub-signature-256'), secret)) {
      return res.status(401).json({ error: 'Signature tidak valid' });
    }
    const event = req.get('x-github-event'), delivery = req.get('x-github-delivery');
    if (event === 'ping') return res.json({ status: 'pong' });
    if (event !== 'push') return res.status(202).json({ status: 'diabaikan' });
    let job;
    try { job = toJob(JSON.parse(req.body)); } catch {
      return res.status(400).json({ error: 'Payload tidak terbaca. Pakai content type application/json' });
    }
    if (!delivery) return res.status(400).json({ error: 'X-GitHub-Delivery tidak ada' });
    if (job.repo.toLowerCase() !== repo.toLowerCase()) return res.status(202).json({ status: 'repo_tidak_terdaftar' });
    onPush(delivery, { ...job, repo });
    res.status(202).json({ status: 'diterima' });
  });
  app.use(errorHandler);
  return app;
}

module.exports = { createWebhookApp, errorHandler, validSignature };
