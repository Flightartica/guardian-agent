'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Database = require('better-sqlite3');

const SCHEMA_PATH = path.join(__dirname, 'schema.sql');
const TRACKED_TABLES = [
  'projects',
  'deliveries',
  'push_jobs',
  'incidents',
  'agent_messages',
  'telegram_messages',
  'approvals',
];

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function formatTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}` +
    `${pad(date.getMonth() + 1)}` +
    `${pad(date.getDate())}-` +
    `${pad(date.getHours())}` +
    `${pad(date.getMinutes())}` +
    `${pad(date.getSeconds())}`
  );
}

function loadSchemaBlocks() {
  const sql = fs.readFileSync(SCHEMA_PATH, 'utf8');

  const incidentsTableMatch = sql.match(
    /CREATE TABLE IF NOT EXISTS incidents\s*\([\s\S]*?\n\);/
  );
  if (!incidentsTableMatch) {
    throw new Error('Blok CREATE TABLE incidents tidak ditemukan di schema.sql');
  }
  const createIncidentsNewSql = incidentsTableMatch[0].replace(
    /^CREATE TABLE IF NOT EXISTS incidents\b/,
    'CREATE TABLE incidents_new'
  );

  const incidentsIndexMatch = sql.match(
    /CREATE INDEX IF NOT EXISTS idx_incidents_fingerprint[^;]*;/
  );
  if (!incidentsIndexMatch) {
    throw new Error('Blok indeks idx_incidents_fingerprint tidak ditemukan di schema.sql');
  }

  const billingTableMatch = sql.match(
    /CREATE TABLE IF NOT EXISTS billing_snapshots\s*\([\s\S]*?\n\);/
  );
  if (!billingTableMatch) {
    throw new Error('Blok CREATE TABLE billing_snapshots tidak ditemukan di schema.sql');
  }

  const billingIndexMatch = sql.match(
    /CREATE INDEX IF NOT EXISTS idx_billing_snapshots_project[^;]*;/
  );
  if (!billingIndexMatch) {
    throw new Error('Blok indeks idx_billing_snapshots_project tidak ditemukan di schema.sql');
  }

  return {
    createIncidentsNewSql,
    createIncidentsIndexSql: incidentsIndexMatch[0],
    createBillingTableSql: billingTableMatch[0],
    createBillingIndexSql: billingIndexMatch[0],
  };
}

function getSchemaIncidentsColumns(createIncidentsNewSql) {
  const mem = new Database(':memory:');
  try {
    mem.exec(createIncidentsNewSql);
    return mem.pragma('table_info(incidents_new)');
  } finally {
    mem.close();
  }
}

function tableExists(db, name) {
  return (
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(name) !== undefined
  );
}

function countTables(db) {
  const counts = {};
  for (const table of TRACKED_TABLES) {
    counts[table] = db.prepare(`SELECT COUNT(*) AS n FROM ${quoteIdent(table)}`).get().n;
  }
  return counts;
}

function computeIncidentsChecksum(db, tableName, sortedCols) {
  const colList = sortedCols.map(quoteIdent).join(', ');
  const rows = db
    .prepare(`SELECT ${colList} FROM ${quoteIdent(tableName)} ORDER BY id`)
    .all();
  return crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}

function migrate(dbPath) {
  if (!dbPath || typeof dbPath !== 'string') {
    throw new Error('Argumen path database wajib diberikan');
  }
  const resolvedPath = path.resolve(dbPath);
  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`File database tidak ditemukan: ${resolvedPath}`);
  }

  const blocks = loadSchemaBlocks();
  const db = new Database(resolvedPath);
  let backupPath = null;

  try {
    db.pragma('foreign_keys = OFF');

    const oldInfo = db.pragma('table_info(incidents)');
    if (oldInfo.length === 0) {
      throw new Error('Tabel incidents tidak ditemukan di database');
    }
    const filePathCol = oldInfo.find((c) => c.name === 'file_path');
    const alreadyMigrated =
      filePathCol !== undefined &&
      filePathCol.notnull === 0 &&
      tableExists(db, 'billing_snapshots');

    if (alreadyMigrated) {
      console.log('sudah termigrasi, tidak ada perubahan');
      return { migrated: false, backupPath: null, counts: countTables(db) };
    }

    const countsBefore = countTables(db);

    const newInfoPreview = getSchemaIncidentsColumns(blocks.createIncidentsNewSql);
    const newNameSet = new Set(newInfoPreview.map((c) => c.name));
    const intersectionSorted = oldInfo
      .map((c) => c.name)
      .filter((name) => newNameSet.has(name))
      .sort();

    if (intersectionSorted.length === 0) {
      throw new Error('Tidak ada kolom irisan antara tabel incidents lama dan baru');
    }

    const checksumBefore = computeIncidentsChecksum(db, 'incidents', intersectionSorted);

    backupPath = path.join(
      path.dirname(resolvedPath),
      `backup-sebelum-tahap3-${formatTimestamp()}.db`
    );
    const escapedBackup = backupPath.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escapedBackup}'`);

    const runMigration = db.transaction(() => {
      db.exec('DROP TABLE IF EXISTS incidents_new');
      db.exec(blocks.createIncidentsNewSql);

      const txOldInfo = db.pragma('table_info(incidents)');
      const txNewInfo = db.pragma('table_info(incidents_new)');
      const txOldNames = new Set(txOldInfo.map((c) => c.name));
      const txNewNames = new Set(txNewInfo.map((c) => c.name));

      const onlyInOld = txOldInfo
        .map((c) => c.name)
        .filter((name) => !txNewNames.has(name));
      if (onlyInOld.length > 0) {
        throw new Error(
          `Kolom ada di tabel incidents lama tetapi tidak ada di incidents_new: ${onlyInOld.join(', ')}`
        );
      }

      const missingRequired = txNewInfo
        .filter((c) => !txOldNames.has(c.name) && c.notnull === 1 && c.dflt_value === null)
        .map((c) => c.name);
      if (missingRequired.length > 0) {
        throw new Error(
          `Kolom NOT NULL tanpa default di incidents_new tidak ada di tabel lama: ${missingRequired.join(', ')}`
        );
      }

      const txIntersectionSorted = txOldInfo
        .map((c) => c.name)
        .filter((name) => txNewNames.has(name))
        .sort();

      if (
        txIntersectionSorted.length !== intersectionSorted.length ||
        txIntersectionSorted.some((name, idx) => name !== intersectionSorted[idx])
      ) {
        throw new Error('Daftar kolom irisan berubah di dalam transaksi');
      }

      const insertCols = txIntersectionSorted.map(quoteIdent).join(', ');
      db.exec(
        `INSERT INTO incidents_new (${insertCols}) SELECT ${insertCols} FROM incidents`
      );

      const newIncidentsCount = db
        .prepare('SELECT COUNT(*) AS n FROM incidents_new')
        .get().n;
      if (newIncidentsCount !== countsBefore.incidents) {
        throw new Error(
          `Jumlah baris incidents_new (${newIncidentsCount}) tidak cocok dengan sebelum migrasi (${countsBefore.incidents})`
        );
      }

      const checksumAfter = computeIncidentsChecksum(
        db,
        'incidents_new',
        txIntersectionSorted
      );
      if (checksumAfter !== checksumBefore) {
        throw new Error('Checksum kolom irisan incidents_new tidak cocok dengan tabel lama');
      }

      db.exec('DROP TABLE incidents');
      db.exec('ALTER TABLE incidents_new RENAME TO incidents');
      db.exec(blocks.createIncidentsIndexSql);
      db.exec(blocks.createBillingTableSql);
      db.exec(blocks.createBillingIndexSql);

      const countsAfter = countTables(db);
      for (const table of TRACKED_TABLES) {
        if (countsAfter[table] !== countsBefore[table]) {
          throw new Error(
            `Jumlah baris tabel ${table} berubah di dalam transaksi (sebelum: ${countsBefore[table]}, sesudah: ${countsAfter[table]})`
          );
        }
      }

      const fkErrors = db.pragma('foreign_key_check');
      if (fkErrors.length > 0) {
        throw new Error(`PRAGMA foreign_key_check menemukan masalah: ${JSON.stringify(fkErrors)}`);
      }

      const integrity = db.pragma('integrity_check', { simple: true });
      if (integrity !== 'ok') {
        throw new Error(`PRAGMA integrity_check gagal: ${integrity}`);
      }

      return { countsAfter, integrity };
    });

    const { countsAfter, integrity } = runMigration();

    console.log('Migrasi Tahap 3 selesai.');
    console.log(`Backup: ${backupPath}`);
    console.log(`Checksum incidents (kolom irisan, ${intersectionSorted.length} kolom): cocok`);
    for (const table of TRACKED_TABLES) {
      console.log(`Baris ${table}: ${countsBefore[table]} -> ${countsAfter[table]}`);
    }
    console.log('foreign_key_check: kosong');
    console.log(`integrity_check: ${integrity}`);

    return {
      migrated: true,
      backupPath,
      counts: countsAfter,
      intersectionCount: intersectionSorted.length,
    };
  } finally {
    try {
      db.pragma('foreign_keys = ON');
    } catch {
      // Abaikan jika koneksi sudah tertutup
    }
    db.close();
  }
}

if (require.main === module) {
  const dbPath = process.argv[2];
  if (!dbPath) {
    console.error('Penggunaan: node src/db/migrate-tahap3.js <path-database>');
    process.exit(1);
  }
  try {
    migrate(dbPath);
  } catch (err) {
    console.error(`Migrasi gagal: ${err.message}`);
    process.exit(1);
  }
}

module.exports = { migrate };
