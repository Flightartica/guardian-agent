// Membuat satu commit berisi key AWS acak dan palsu di repo sandbox (GITHUB_REPO).
// `ganda`: key yang sama di dua file. Scanner membuat satu insiden, lalu Evaluator menemukan file kedua (re-plan).
const { load } = require('../src/config');
const { GitHubApi } = require('../src/adapters/githubApi');
const { fakeAwsKey } = require('../src/demo/generator');

async function main() {
  const { github } = load();
  if (!github) throw new Error('Isi GITHUB_REPO, GITHUB_TOKEN, dan GITHUB_WEBHOOK_SECRET di .env dulu');
  const stamp = Date.now(), key = fakeAwsKey();
  const files = [{ path: `uji/config-${stamp}.py`, content: `AWS_ACCESS_KEY_ID = "${key}"\n` }];
  if (process.argv[2] === 'ganda') files.push({ path: `uji/worker-${stamp}.js`, content: `const awsAccessKey = "${key}";\n` });
  const sha = await new GitHubApi(github).commitToDefault(github.repo, files, 'Uji Guardian: key palsu');
  console.log(`Commit ${sha.slice(0, 7)} dibuat di ${github.repo}: ${files.map(f => f.path).join(', ')}`);
}

main().catch(err => { console.error(`Gagal${err.status ? ` (${err.status})` : ''}: ${err.message}`); process.exitCode = 1; });
