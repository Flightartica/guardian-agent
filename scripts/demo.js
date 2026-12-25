const { load } = require('../src/config');

async function main() {
  const { port } = load();
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${port}/demo/run/${process.argv[2]}`, { method: 'POST' });
  } catch {
    throw new Error('Server belum jalan. Buka terminal lain lalu jalankan: npm run demo');
  }
  if (res.status === 404) throw new Error('Skenario tidak ada, atau server tidak dalam mode demo (npm run demo)');
  if (!res.ok) throw new Error(`Server menjawab ${res.status}`);
  for (const r of await res.json()) {
    console.log(r.incidents.length ? `Insiden dibuat: #${r.incidents.join(', #')}` : `Tidak ada insiden baru (${r.status})`);
  }
}

main().catch(err => { console.error(err.message); process.exitCode = 1; });
