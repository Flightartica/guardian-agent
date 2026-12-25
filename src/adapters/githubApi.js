const { Octokit } = require('@octokit/rest');
const { wholeFilePatch } = require('../core/diff');

const TIMEOUT_MS = 15000;
const quiet = () => {}; // 404 adalah jawaban wajar di sini; error lain dilaporkan pemanggil

class GitHubApi {
  constructor({ token, baseUrl }) {
    this.octokit = new Octokit({ auth: token, userAgent: 'guardian-agent', log: { debug: quiet, info: quiet, warn: console.warn, error: quiet }, ...(baseUrl && { baseUrl }) });
    this.octokit.hook.before('request', o => { o.request = { ...o.request, signal: AbortSignal.timeout(TIMEOUT_MS) }; });
  }

  // File yang berubah pada satu commit, dalam bentuk { filename, patch }.
  async commitFiles(repoFullName, sha) {
    const [owner, repo] = repoFullName.split('/');
    const files = await this.octokit.paginate(this.octokit.rest.repos.getCommit, { owner, repo, ref: sha, per_page: 100 },
      res => res.data.files || []);
    const out = [];
    for (const f of files) {
      if (f.status === 'removed') continue;
      let patch = f.patch;
      // GitHub tidak menyertakan patch untuk diff yang terlalu besar, jadi seluruh isi file dipindai.
      if (!patch && f.changes > 0) {
        const res = await this.octokit.rest.repos.getContent({ owner, repo, path: f.filename, ref: sha, mediaType: { format: 'raw' } });
        patch = wholeFilePatch(res.data);
      }
      out.push({ filename: f.filename, patch });
    }
    return out;
  }

  params(repoFullName) {
    const [owner, repo] = repoFullName.split('/');
    return { owner, repo };
  }
  async orNull(promise) {
    try { return (await promise).data; } catch (err) { if (err.status === 404) return null; throw err; }
  }

  // Isi branch saat ini, atau null jika branch tidak ada. Tanpa nama berarti branch default.
  async snapshot(repoFullName, branch) {
    const p = this.params(repoFullName), { repos, git } = this.octokit.rest;
    const name = branch || (await repos.get(p)).data.default_branch;
    const info = await this.orNull(repos.getBranch({ ...p, branch: name }));
    if (!info) return null;
    const tree = (await git.getTree({ ...p, tree_sha: info.commit.commit.tree.sha, recursive: 'true' })).data;
    if (tree.truncated) throw Object.assign(new Error('Repo terlalu besar untuk dibaca sekaligus'), { status: 422 });
    return { branch: name, sha: info.commit.sha, treeSha: tree.sha, entries: new Map(tree.tree.map(e => [e.path, e])) };
  }

  // null untuk symlink, submodule, atau isi yang bukan UTF-8.
  async readText(repoFullName, entry) {
    if (!['100644', '100755'].includes(entry.mode)) return null;
    const { data } = await this.octokit.rest.git.getBlob({ ...this.params(repoFullName), file_sha: entry.sha });
    const bytes = Buffer.from(data.content, 'base64'), text = bytes.toString('utf8');
    return Buffer.from(text).equals(bytes) ? text : null;
  }

  // Commit belum terlihat di branch mana pun sampai createBranch dipanggil.
  async createCommit(repoFullName, base, changes, message) {
    const p = this.params(repoFullName), { git } = this.octokit.rest;
    const tree = await git.createTree({ ...p, base_tree: base.treeSha, tree: changes.map(c => ({
      path: c.path, mode: base.entries.get(c.path)?.mode || '100644', type: 'blob', ...(c.content === null ? { sha: null } : { content: c.content }) })) });
    return (await git.createCommit({ ...p, message, tree: tree.data.sha, parents: [base.sha] })).data.sha;
  }
  async branchExists(repoFullName, branch) {
    return await this.orNull(this.octokit.rest.repos.getBranch({ ...this.params(repoFullName), branch })) !== null;
  }
  async createBranch(repoFullName, branch, sha) {
    await this.octokit.rest.git.createRef({ ...this.params(repoFullName), ref: `refs/heads/${branch}`, sha });
  }

  async findPull(repoFullName, branch) {
    const p = this.params(repoFullName);
    return (await this.octokit.rest.pulls.list({ ...p, head: `${p.owner}:${branch}`, state: 'all' })).data[0]?.html_url;
  }
  async getPull(repoFullName, number) {
    const { data } = await this.octokit.rest.pulls.get({ ...this.params(repoFullName), pull_number: number });
    return { merged: data.merged, state: data.state };
  }
  async createPull(repoFullName, pull) {
    return (await this.octokit.rest.pulls.create({ ...this.params(repoFullName), ...pull })).data.html_url;
  }
  async findIssue(repoFullName, marker) {
    const { data } = await this.octokit.rest.issues.listForRepo({ ...this.params(repoFullName), state: 'all', per_page: 100 });
    return data.find(i => i.body?.includes(marker))?.html_url;
  }
  async createIssue(repoFullName, issue) {
    return (await this.octokit.rest.issues.create({ ...this.params(repoFullName), ...issue })).data.html_url;
  }

  // Dipakai skrip uji: satu commit ke branch default, tanpa force.
  async commitToDefault(repoFullName, changes, message) {
    const base = await this.snapshot(repoFullName), sha = await this.createCommit(repoFullName, base, changes, message);
    await this.octokit.rest.git.updateRef({ ...this.params(repoFullName), ref: `heads/${base.branch}`, sha, force: false });
    return sha;
  }
}

module.exports = { GitHubApi };
