'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { migrate } = require('../src/db/migrate-tahap3');

const FIXTURE_SCHEMA_PATH = path.join(
  __dirname,
  'fixtures',
  'schema-before-migration.sql'
);

const NULLABLE_SECRET_COLS = [
  'file_path',
  'line',
  'secret_masked',
  'fingerprint',
  'commit_sha',
  'author',
  'rule',
];

function setupTempDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guardian-migrate-tahap3-'));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const dbPath = path.join(dir, 'test.db');
  const schemaSql = fs.readFileSync(FIXTURE_SCHEMA_PATH, 'utf8');
  const db = new Database(dbPath);
  try {
    db.pragma('foreign_keys = ON');
    db.exec(schemaSql);
  } finally {
    db.close();
  }
  return { dir, dbPath };
}

function seedLegacyData(dbPath) {
  const now = 1700000000000;
  const db = new Database(dbPath);
  try {
    db.pragma('foreign_keys = ON');
    db.prepare(
      'INSERT INTO projects (id, repo_full_name, env, shared) VALUES (?, ?, ?, ?)'
    ).run('proj-1', 'contoh/repo', 'prod', 0);

    const incidentInfo = db
      .prepare(
        `INSERT INTO incidents (
          project_id, kind, priority, status, detected_by, rule, label, work,
          file_path, line, secret_masked, fingerprint, commit_sha, author,
          needs_approval, responder_id, payment, received_at, created_at,
          approved_at, started_at, finished_at, branch, dry_run, fix_sha,
          pr_url, issue_url, note, parent_id, depth, verified_at, merged_at, rotated_at
        ) VALUES (
          @project_id, @kind, @priority, @status, @detected_by, @rule, @label, @work,
          @file_path, @line, @secret_masked, @fingerprint, @commit_sha, @author,
          @needs_approval, @responder_id, @payment, @received_at, @created_at,
          @approved_at, @started_at, @finished_at, @branch, @dry_run, @fix_sha,
          @pr_url, @issue_url, @note, @parent_id, @depth, @verified_at, @merged_at, @rotated_at
        )`
      )
      .run({
        project_id: 'proj-1',
        kind: 'secret',
        priority: 3,
        status: 'menunggu_izin',
        detected_by: 'scanner',
        rule: 'dummy-rule',
        label: 'Test Secret',
        work: 2,
        file_path: 'src/config.js',
        line: 12,
        secret_masked: 'xxxx...0000',
        fingerprint: 'fp-uji-0001',
        commit_sha: 'abc123def456',
        author: 'tester',
        needs_approval: 1,
        responder_id: null,
        payment: null,
        received_at: now,
        created_at: now,
        approved_at: null,
        started_at: null,
        finished_at: null,
        branch: 'main',
        dry_run: 1,
        fix_sha: null,
        pr_url: null,
        issue_url: null,
        note: 'catatan uji',
        parent_id: null,
        depth: 0,
        verified_at: null,
        merged_at: null,
        rotated_at: null,
      });

    const incidentId = Number(incidentInfo.lastInsertRowid);

    db.prepare(
      `INSERT INTO agent_messages (incident_id, sender, receiver, performative, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(incidentId, 'scanner', 'coordinator', 'inform', '{"ok":true}', now);

    db.prepare(
      `INSERT INTO telegram_messages (incident_id, chat_id, message_id, state)
       VALUES (?, ?, ?, ?)`
    ).run(incidentId, 123456, 789, 'menunggu_izin');

    db.prepare(
      `INSERT INTO approvals (incident_id, decision, decided_by, requested_at, decided_at, real)
       VALUES (?, 'pending', NULL, ?, NULL, 0)`
    ).run(incidentId, now);

    const incidentBefore = db
      .prepare('SELECT * FROM incidents WHERE id = ?')
      .get(incidentId);
    const agentMessageBefore = db
      .prepare('SELECT * FROM agent_messages WHERE incident_id = ?')
      .get(incidentId);
    const telegramMessageBefore = db
      .prepare('SELECT * FROM telegram_messages WHERE incident_id = ?')
      .get(incidentId);
    const approvalBefore = db
      .prepare('SELECT * FROM approvals WHERE incident_id = ?')
      .get(incidentId);

    return {
      incidentId,
      incidentBefore,
      agentMessageBefore,
      telegramMessageBefore,
      approvalBefore,
    };
  } finally {
    db.close();
  }
}

test('migrasi menjaga data insiden, relasi FK, membuat kolom secret nullable dan billing_snapshots', (t) => {
  const { dbPath } = setupTempDb(t);
  const seeded = seedLegacyData(dbPath);

  const result = migrate(dbPath);
  assert.equal(result.migrated, true);
  assert.equal(fs.existsSync(result.backupPath), true);

  const db = new Database(dbPath);
  try {
    const info = db.pragma('table_info(incidents)');
    for (const colName of NULLABLE_SECRET_COLS) {
      const col = info.find((c) => c.name === colName);
      assert.ok(col, `kolom ${colName} harus ada`);
      assert.equal(col.notnull, 0, `kolom ${colName} harus nullable`);
    }

    const incidentAfter = db
      .prepare('SELECT * FROM incidents WHERE id = ?')
      .get(seeded.incidentId);
    assert.deepEqual(incidentAfter, seeded.incidentBefore);

    const agentMessageAfter = db
      .prepare('SELECT * FROM agent_messages WHERE incident_id = ?')
      .get(seeded.incidentId);
    assert.deepEqual(agentMessageAfter, seeded.agentMessageBefore);

    const telegramMessageAfter = db
      .prepare('SELECT * FROM telegram_messages WHERE incident_id = ?')
      .get(seeded.incidentId);
    assert.deepEqual(telegramMessageAfter, seeded.telegramMessageBefore);

    const approvalAfter = db
      .prepare('SELECT * FROM approvals WHERE incident_id = ?')
      .get(seeded.incidentId);
    assert.deepEqual(approvalAfter, seeded.approvalBefore);

    const billingTable = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'billing_snapshots'")
      .get();
    assert.ok(billingTable, 'tabel billing_snapshots harus ada');

    assert.deepEqual(db.pragma('foreign_key_check'), []);
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
  } finally {
    db.close();
  }
});

test('migrasi bersifat idempotent saat dijalankan dua kali', (t) => {
  const { dbPath } = setupTempDb(t);
  const seeded = seedLegacyData(dbPath);

  const first = migrate(dbPath);
  assert.equal(first.migrated, true);

  const second = migrate(dbPath);
  assert.equal(second.migrated, false);
  assert.equal(second.backupPath, null);

  const db = new Database(dbPath);
  try {
    const incidentAfter = db
      .prepare('SELECT * FROM incidents WHERE id = ?')
      .get(seeded.incidentId);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM incidents').get().n, 1);
    assert.deepEqual(incidentAfter, seeded.incidentBefore);
    assert.deepEqual(second.counts, first.counts);
  } finally {
    db.close();
  }
});

test('insert insiden biaya dengan kolom secret bernilai NULL berhasil setelah migrasi', (t) => {
  const { dbPath } = setupTempDb(t);
  seedLegacyData(dbPath);
  migrate(dbPath);

  const now = 1700000001000;
  const db = new Database(dbPath);
  try {
    db.pragma('foreign_keys = ON');
    const info = db
      .prepare(
        `INSERT INTO incidents (
          project_id, kind, priority, status, detected_by, label, work,
          file_path, line, secret_masked, fingerprint, commit_sha, author, rule,
          needs_approval, received_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?, ?, ?)`
      )
      .run('proj-1', 'cost', 4, 'menunggu_izin', 'cost_monitor', 'Lonjakan Biaya', 3, 1, now, now);

    const row = db
      .prepare('SELECT id, kind, file_path, line, secret_masked, fingerprint, commit_sha, author, rule FROM incidents WHERE id = ?')
      .get(info.lastInsertRowid);
    assert.equal(row.kind, 'cost');
    for (const colName of NULLABLE_SECRET_COLS) {
      assert.equal(row[colName], null);
    }
  } finally {
    db.close();
  }
});

test('migrate melempar error jika path database tidak ada', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guardian-migrate-missing-'));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const missingPath = path.join(dir, 'tidak-ada.db');
  assert.throws(() => migrate(missingPath), /tidak ditemukan/);
});
