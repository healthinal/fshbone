// Files from public GitHub repositories and resources from their CI builds on build.fhir.org.

const BRANCH_CACHE_MS = 10 * 60 * 1000;

export const normRepo = text => text.trim().replace(/^https:\/\/github\.com\//, "").replace(/\/$/, "");
export const validRepo = repo => /^[\w.-]+\/[\w.-]+$/.test(repo);
const segments = path => path.split("/").map(encodeURIComponent).join("/");

// Costs one GitHub API request.
async function listFiles(repo, branch) {
  const res = await fetch(`https://api.github.com/repos/${repo}/git/trees/${encodeURIComponent(branch || "HEAD")}?recursive=1`);
  if (res.ok) {
    const tree = await res.json();
    return { paths: tree.tree.filter(t => t.type === "blob").map(t => t.path), truncated: tree.truncated };
  }
  if (res.status === 404) throw new Error(`${repo}${branch ? "@" + branch : ""} not found (or private)`);
  if (res.headers.get("x-ratelimit-remaining") === "0") {
    const reset = new Date(res.headers.get("x-ratelimit-reset") * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    throw new Error(`GitHub rate limit reached (60 requests per hour per IP without login). Try again at ${reset}.`);
  }
  throw new Error(`GitHub API answered ${res.status}`);
}

// The FSH files SUSHI would read: input/fsh if there is one, otherwise all .fsh files.
export function pickFsh(paths) {
  const fsh = paths.filter(p => p.endsWith(".fsh") && !p.includes("fsh-generated/"));
  const input = fsh.filter(p => p.startsWith("input/fsh/"));
  return input.length ? input : fsh;
}

async function fetchAll(urls, onProgress) {
  const results = new Array(urls.length);
  let next = 0, done = 0;
  async function worker() {
    while (next < urls.length) {
      const i = next++;
      const res = await fetch(urls[i]);
      results[i] = res.ok ? await res.text() : null;
      onProgress(++done, urls.length);
    }
  }
  await Promise.all(Array.from({ length: 12 }, worker));
  return results;
}

// Returns { files: [{ path, text }], igId, truncated }.
export async function loadRepo(repo, branch, onProgress) {
  const list = await listFiles(repo, branch);
  const paths = pickFsh(list.paths);
  if (!paths.length) throw new Error("no .fsh files in this branch");
  const raw = p => `https://raw.githubusercontent.com/${repo}/${branch || "HEAD"}/${segments(p)}`;
  const config = list.paths.includes("sushi-config.yaml") ? fetch(raw("sushi-config.yaml")).then(r => (r.ok ? r.text() : "")) : "";
  const texts = await fetchAll(paths.map(raw), onProgress);
  return {
    files: paths.map((p, i) => ({ path: p, text: texts[i] })).filter(f => f.text != null),
    igId: (await config).match(/^id:\s*(\S+)/m)?.[1] ?? null,
    truncated: list.truncated,
  };
}

// Branches and open pull requests, cached for the session. Costs two GitHub API requests.
export async function branchOptions(repo) {
  const key = `fshbone:branches:${repo}`;
  try {
    const cached = JSON.parse(sessionStorage.getItem(key));
    if (cached && Date.now() - cached.time < BRANCH_CACHE_MS) return cached;
  } catch {}
  const [b, p] = await Promise.all([
    fetch(`https://api.github.com/repos/${repo}/branches?per_page=100`),
    fetch(`https://api.github.com/repos/${repo}/pulls?state=open&per_page=50`),
  ]);
  if (!b.ok) throw new Error(b.headers.get("x-ratelimit-remaining") === "0" ? "GitHub rate limit reached. You can still type a branch name." : `No branch list (GitHub answered ${b.status}).`);
  const data = {
    time: Date.now(),
    branches: (await b.json()).map(x => x.name),
    truncated: /rel="next"/.test(b.headers.get("link") ?? ""),
    // Branches of pull requests from forks live in the fork, so keep the head repository.
    pulls: p.ok ? (await p.json()).filter(x => x.head.repo).map(x => ({ number: x.number, title: x.title, branch: x.head.ref, repo: x.head.repo.full_name })) : [],
  };
  sessionStorage.setItem(key, JSON.stringify(data));
  return data;
}

export const fileUrl = ({ repo, branch }, path, line, endLine) =>
  `https://github.com/${repo}/blob/${segments(branch || "HEAD")}/${segments(path)}#L${line}-L${endLine}`;

export const buildBase = ({ repo, branch }) => `https://build.fhir.org/ig/${repo}/${branch ? `branches/${encodeURIComponent(branch)}/` : ""}`;

const indexCache = {};

// The ImplementationGuide resource of the CI build lists every published resource as Type/id.
// Resolves to a Map from id to type, or null without a build.
export function buildIndex(source) {
  const url = `${buildBase(source)}ImplementationGuide-${source.igId}.json`;
  return (indexCache[url] ??= fetch(url)
    .then(r => (r.ok ? r.json() : null))
    .then(ig => ig && new Map((ig.definition?.resource ?? [])
      .map(r => r.reference?.reference?.split("/")).filter(x => x?.length === 2).map(([type, id]) => [id, type])))
    .catch(() => null));
}
