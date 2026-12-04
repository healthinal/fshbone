import mermaid from "mermaid";
import elkLayouts from "@mermaid-js/layout-elk";
import { parseFiles } from "./parse.js";
import { buildModel, chart, firstStep, isExample, LINK_STYLES, parts, publishedParents, reachable, substitute, usedBy } from "./graph.js";
import { branchOptions, buildBase, buildIndex, fileUrl, loadRepo, normRepo, pickFsh, validRepo } from "./github.js";
import { DEFAULT_REPO, REPOS } from "./repos.js";
import { combo } from "./combo.js";
import { panzoom } from "./panzoom.js";
import { esc } from "./html.js";

const $ = id => document.getElementById(id);
const MAX_NODES = 400;

// The ELK engine is only downloaded when the first ELK diagram is drawn.
mermaid.registerLayoutLoaders(elkLayouts);
mermaid.initialize({ startOnLoad: false, maxTextSize: 1e6, maxEdges: 5000, flowchart: { htmlLabels: true, useMaxWidth: false } });

const state = {
  model: null,     // see buildModel
  issues: [],      // syntax errors
  source: null,    // { repo, branch, igId } when loaded from GitHub, null for a local folder
  loaded: null,    // "repo@branch" of the loaded files
  diagram: null,   // node id -> name in the current diagram
  pan: null,       // pan and zoom of the current diagram
  view: "fsh",     // tab in the side panel
  copy: "",        // JSON or XML shown in the side panel
  renders: 0,
  layout: "auto",  // Mermaid layout, see LAYOUTS
};

// "auto": ELK lays out "built from" diagrams in tidy layers. For "what uses it" dagre stays narrower and keeps the order.
const LAYOUTS = { auto: "Automatic", dagre: "dagre", elk: "ELK layered", "elk.mrtree": "ELK tree", "elk.stress": "ELK stress", "elk.force": "ELK force" };

const entity = name => state.model?.entities[name];
const currentSource = () => `${$("repo").value.trim()}@${$("branch").value.trim()}`;

// ---------- loading ----------

function status(html, error = false) {
  $("status").innerHTML = html;
  $("status").className = error ? "error" : "";
  $("loader-text").innerHTML = html;
}

function intro() {
  $("side").innerHTML = `<p>Pick a repository from the list or type any public GitHub repository, then click Load. You can also open a local folder with FSH files.</p>
    <p class="meta">The file list costs one GitHub API request (60 per hour per IP without login). The files come from raw.githubusercontent.com, which has no such limit.
    Parsing uses SUSHI's own FSH grammar.</p>`;
}

async function loadGithub() {
  const repo = normRepo($("repo").value);
  const branch = $("branch").value.trim();
  if (!validRepo(repo)) return status("Enter a repository as owner/repo", true);
  // The loader only covers an empty page. Loaded content stays visible until the new files are ready.
  const empty = !state.model;
  $("loader").hidden = !empty;
  try {
    status(`Listing ${esc(repo)} …`);
    const { files, igId, truncated } = await loadRepo(repo, branch, (n, total) => status(`Loading ${n} / ${total} files …`));
    state.source = { repo, branch, igId };
    show(files, `${repo}@${branch || "default branch"}${truncated ? ", file list truncated" : ""}`);
  } catch (e) {
    status(esc(e.message), true);
    if (empty) intro();
  } finally {
    $("loader").hidden = true;
  }
}

async function loadFolder(fileList) {
  const all = [...fileList].map(f => ({ file: f, path: f.webkitRelativePath || f.name }));
  const root = all[0]?.path.split("/")[0];
  const rel = p => (all.every(f => f.path.startsWith(root + "/")) ? p.slice(root.length + 1) : p);
  const keep = new Set(pickFsh(all.map(f => rel(f.path))));
  const files = await Promise.all(all.filter(f => keep.has(rel(f.path))).map(async f => ({ path: rel(f.path), text: await f.file.text() })));
  if (!files.length) return status("No .fsh files in this folder", true);
  $("repo").value = "";
  $("branch").value = "";
  state.source = null;
  show(files, `local folder ${root ?? ""}`);
}

function show(files, label) {
  const parsed = parseFiles(files);
  state.model = buildModel(parsed);
  state.issues = parsed.issues;
  state.loaded = currentSource();

  const entities = Object.values(state.model.entities);
  $("names").innerHTML = Object.keys(state.model.entities).sort().map(n => `<option value="${esc(n)}">`).join("");
  const count = kind => entities.filter(e => e.kind === kind).length;
  status(`${esc(label)}: ${files.length} files, ${count("Instance")} instances, ${count("RuleSet")} RuleSets` +
    (state.issues.length ? `, <a id="show-issues">${state.issues.length} syntax errors</a>` : ", no syntax errors") +
    (state.source ? ` &middot; <a href="${esc(buildBase(state.source))}" target="_blank">CI build</a>` : ""));
  $("show-issues")?.addEventListener("click", showIssues);

  if (!entity($("name").value.trim())) $("name").value = "";
  render();
}

function showIssues() {
  $("side").innerHTML = `<h2>Syntax errors</h2><p class="meta">As reported by SUSHI's FSH grammar.</p><ul>` +
    state.issues.map(i => `<li>${esc(i.file)}:${i.line}<br>${esc(i.msg)}</li>`).join("") + "</ul>";
}

// ---------- diagram ----------

function diagramNodes(root, mode, opts) {
  const nodes = new Set();
  if (mode !== "usedby") reachable(state.model, root, opts).forEach(n => nodes.add(n));
  if (mode !== "deps") reachable(state.model, root, { ...opts, reverse: true }).forEach(n => nodes.add(n));
  return nodes;
}

// Shows next to References and Profiles how many links of that kind the diagram has with the option on.
function optionCounts(root, mode, opts) {
  for (const [key, kind] of [["refs", "ref"], ["profiles", "profile"]]) {
    let n = null;
    if (root) {
      const nodes = diagramNodes(root, mode, { ...opts, [key]: true });
      n = 0;
      for (const s of nodes) for (const [t, l] of Object.entries(state.model.edges[s] ?? {})) if (l === kind && nodes.has(t)) n++;
    }
    $(`${key}-count`).textContent = n === null ? "" : `(${n})`;
    $(key).parentElement.classList.toggle("none", n === 0);
  }
}

async function render() {
  const root = $("name").value.trim(), mode = $("mode").value;
  const opts = { depth: parseInt($("depth").value) || 0, refs: $("refs").checked, profiles: $("profiles").checked, files: $("files").checked };
  saveHash(false);
  const known = state.model && !!entity(root);
  optionCounts(known && root, mode, opts);
  if (!state.model) return;
  if (!root) return overview();
  if (!known) { $("count").textContent = `unknown: ${root}`; return; }

  const nodes = diagramNodes(root, mode, opts);
  $("count").textContent = `${nodes.size} nodes`;
  pick(root);
  if (nodes.size > MAX_NODES) {
    $("graph").innerHTML = `<p>${nodes.size} nodes is too many to draw. Set a depth, or turn off References or Profiles.</p>`;
    return;
  }
  const { text: body, ids } = chart(state.model, root, nodes, opts, mode === "usedby" ? "RL" : "LR");
  const layout = state.layout !== "auto" ? state.layout : mode === "usedby" ? "dagre" : "elk";
  const text = `---\nconfig:\n  layout: ${layout}\n---\n${body}`;
  const { svg } = await mermaid.render(`g${state.renders++}`, text);
  state.diagram = new Map([...ids].map(([name, id]) => [id, name]));
  $("graph").innerHTML = `<div id="canvas">${svg}<div class="toolbar">` +
    `<button data-zoom="in" title="Zoom in">+</button><button data-zoom="out" title="Zoom out">−</button><button data-zoom="fit" title="Fit the width">Fit</button></div></div>` +
    `<div class="below"><details><summary>Mermaid source</summary><pre>${esc(text)}</pre></details>` +
    `<label>Layout <select id="layout">${Object.entries(LAYOUTS).map(([v, t]) =>
      `<option value="${v}"${v === state.layout ? " selected" : ""}>${t}</option>`).join("")}</select></label></div>`;
  state.pan = panzoom($("canvas"), $("canvas").querySelector("svg"));
  state.pan.fit();
}

// Mermaid names node elements like "flowchart-n3-12", where n3 is the id from chart().
function nodeName(el) {
  const id = el.closest(".node")?.id.match(/flowchart-(n\d+)-\d+$/)?.[1];
  return id && state.diagram?.get(id);
}

// ---------- side panel ----------

function linkName(line, name) {
  const i = line.indexOf(name);
  if (i < 0) return esc(line);
  return esc(line.slice(0, i)) + `<a data-pick="${esc(name)}">${esc(name)}</a>` + esc(line.slice(i + name.length));
}

// FSH lines as HTML, with inserted RuleSets expanded below their insert rules.
// owner is the definition the lines belong to, null for the body of a parameterized RuleSet.
// data-links names the definitions a line links to.
function expand(lines, firstLine, owner, seen) {
  const e = entity(owner);
  return lines.map((line, i) => {
    const links = state.model.lines[owner]?.[firstLine + i];
    const attr = links ? ` data-links="${esc(links.join(" "))}"` : "";
    const ins = e?.inserts[firstLine + i];
    const rs = ins && entity(ins.name);
    if (!rs || rs.kind !== "RuleSet") return `<div${attr}>${esc(line) || " "}</div>`;
    const head = `<div class="via"${attr}>${linkName(line, ins.name)}</div>`;
    if (seen.has(ins.name)) return head;
    const inner = rs.params
      ? expand(substitute(rs, ins.args ?? []), 0, null, seen)
      : expand(rs.source.slice(1), rs.line + 1, ins.name, new Set([...seen, ins.name]));
    return head + `<div class="inserted">${inner}</div>`;
  }).join("");
}

const expanded = e => expand(e.source, e.line, e.name, new Set([e.name]));

// Hovering a box highlights the FSH lines that link to it, or to the first box on the way there.
function highlightLines(name) {
  document.querySelectorAll("#view .hl").forEach(el => el.classList.remove("hl"));
  const shown = $("side").dataset.name;
  if (!name || name === shown || !$("view")) return;
  const linesTo = n => [...$("view").querySelectorAll("[data-links]")].filter(el => el.dataset.links.split(" ").includes(n));
  let els = linesTo(name);
  if (!els.length) {
    const step = firstStep(state.model, shown, name);
    if (step) els = linesTo(step);
  }
  for (const el of els) {
    el.classList.add("hl");
    if (el.nextElementSibling?.classList.contains("inserted")) el.nextElementSibling.classList.add("hl");
  }
  els[0]?.scrollIntoView({ block: "nearest" });
}

// Hovering an FSH line highlights the boxes it links to.
function highlightBoxes(names) {
  document.querySelectorAll("#graph .node.hl").forEach(el => el.classList.remove("hl"));
  for (const [id, name] of state.diagram ?? [])
    if (names.includes(name)) $("graph").querySelector(`.node[id*="flowchart-${id}-"]`)?.classList.add("hl");
}

function pick(name) {
  const e = entity(name);
  if (!e) return;
  const tabs = e.kind === "Instance" && state.source;
  const where = `${esc(e.file)}:${e.line}`;
  state.view = "fsh";
  $("side").dataset.name = name;
  $("side").innerHTML = `
    <h2>${esc(name)}</h2>
    <div class="meta">${esc(e.kind)} in ${state.source
      ? `<a href="${esc(fileUrl(state.source, e.path, e.line, e.endLine))}" target="_blank">${where}</a>` : where}${e.instanceOf ? ` &middot; ${linkName(e.instanceOf, e.instanceOf)}` : ""} &middot; used by ${Object.keys(state.model.rev[name] ?? {}).length}</div>
    <button data-root="${esc(name)}" data-mode="deps">Built from</button><button data-root="${esc(name)}" data-mode="usedby">Used by</button>
    ${tabs
      ? `<div class="tabs"><button data-view="fsh">FSH</button><button data-view="json">JSON</button><button data-view="xml">XML</button></div>`
      : `<h3>FSH</h3>`}
    <pre id="view"></pre>`;
  if (tabs) showView(name);
  else $("view").innerHTML = expanded(e);
}

const CHECK_ICON = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 8.5l3 3 7-7"/></svg>`;
const COPY_ICON = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="5" y="5" width="9" height="9" rx="1.5"/><path d="M11 5V3.5A1.5 1.5 0 0 0 9.5 2h-6A1.5 1.5 0 0 0 2 3.5v6A1.5 1.5 0 0 0 3.5 11H5"/></svg>`;

// An #inline instance can share its id with a published copy, but it is only published inside its parent.
const isPublished = (name, index) => entity(name).usage !== "#inline" && index.has(entity(name).id ?? name);

async function showView(name) {
  const e = entity(name), view = state.view;
  document.querySelectorAll(".tabs button").forEach(b => b.classList.toggle("on", b.dataset.view === view));
  if (view === "fsh") return ($("view").innerHTML = expanded(e));

  const stale = () => $("side").dataset.name !== name || state.view !== view;
  const base = buildBase(state.source);
  const link = `<a href="${esc(base)}" target="_blank">${esc(base)}</a>`;
  $("view").textContent = "Loading …";
  const index = state.source.igId ? await buildIndex(state.source) : null;
  if (stale()) return;
  if (!index) return ($("view").innerHTML = `No CI build found at ${link}. Builds appear a few minutes after a push.`);

  const id = e.id ?? name, type = isPublished(name, index) && index.get(id);
  if (!type) {
    const parents = publishedParents(state.model, name, n => isPublished(n, index));
    return ($("view").innerHTML = parents.length
      ? `Not published on its own. It is part of ${parents.map(p => `<a data-pick="${esc(p)}">${esc(p)}</a>`).join(", ")}.`
      : `Not in the CI build at ${link}.`);
  }
  const file = `${base}${type}-${encodeURIComponent(id)}`;
  const res = await fetch(`${file}.${view}`).catch(() => null);
  if (stale()) return;
  if (!res) return ($("view").innerHTML = `Could not reach ${link}. Try again in a moment.`);
  if (!res.ok) return ($("view").innerHTML = `The CI build has no ${view.toUpperCase()} for ${esc(type)}/${esc(id)}.`);
  state.copy = await res.text();
  $("view").innerHTML = `<button class="copy" data-copy title="Copy ${view.toUpperCase()}">${COPY_ICON}</button>` +
    `<a href="${esc(file)}.html" target="_blank">Open in the CI build</a>\n\n${esc(state.copy)}`;
}

// ---------- overview ----------

function overview() {
  $("count").textContent = "";
  $("graph").innerHTML = `<div id="overview"><input id="filter" type="search" placeholder="Filter by name, title, profile or file" spellcheck="false"><div id="ov-list"></div></div>`;
  $("filter").addEventListener("input", listOverview);
  listOverview();
  $("side").innerHTML = `<h2>How to browse</h2>
    <p>An IG has no single root, so this page lists everything that was loaded.</p>
    <ul>
      <li><b>Examples</b> (Usage: #example) are what the IG publishes, grouped by profile. Click one to see what it is built from.</li>
      <li><b>Profiles</b>: click one to see its examples.</li>
      <li><b>Definition instances</b> (Usage: #definition), such as TestScripts, are published too.</li>
      <li><b>RuleSets</b> and <b>inline instances</b>: click one to see what uses it. "unused" marks those nothing refers to.</li>
    </ul>
    <p>In a diagram, click a box to read its FSH here, with RuleSets expanded. Double-click it, or use "Built from" and "Used by", to move the diagram to that box. The browser's back button returns to the previous view, "Overview" to this list.</p>`;
}

function listOverview() {
  const model = state.model;
  const f = $("filter").value.trim().toLowerCase();
  const match = e => !f || [e.name, e.title, e.instanceOf, e.file].some(v => v && v.toLowerCase().includes(f));
  const all = Object.values(model.entities).filter(match).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const link = (n, mode, extra = "") => `<a data-go="${esc(n)}" data-mode="${mode}"${extra}>${esc(n)}</a>`;
  const title = e => (e.title ? ` <span class="muted">${esc(e.title)}</span>` : "");
  const uses = n => (usedBy(model, n) ? `<span class="muted">used by ${usedBy(model, n)}</span>` : `<span class="unused">unused</span>`);
  const out = [];

  const examples = all.filter(isExample);
  const byProfile = {};
  for (const e of examples) (byProfile[e.instanceOf ?? "(no InstanceOf)"] ??= []).push(e);
  out.push(`<h3>Examples (${examples.length})</h3>`);
  for (const prof of Object.keys(byProfile).sort()) {
    const head = entity(prof) ? link(prof, "usedby", ' data-profiles="1"') : esc(prof);
    out.push(`<h4>${head} <span class="muted">${byProfile[prof].length}</span></h4><ul>` + byProfile[prof].map(e => {
      const n = parts(model, e.name);
      return `<li>${link(e.name, "deps")}${title(e)}${n ? ` <span class="muted">${n} parts</span>` : ""}</li>`;
    }).join("") + "</ul>");
  }

  const defs = all.filter(e => e.kind !== "Instance" && e.kind !== "RuleSet");
  if (defs.length)
    out.push(`<h3>Profiles and other definitions (${defs.length})</h3><ul>` + defs.map(e => {
      const n = model.instancesOf[e.name]?.length ?? 0;
      return `<li>${link(e.name, "usedby", ' data-profiles="1"')} <span class="muted">${e.kind}${n ? `, ${n} instances` : ""}</span></li>`;
    }).join("") + "</ul>");

  const definitions = all.filter(e => e.kind === "Instance" && e.usage === "#definition");
  if (definitions.length)
    out.push(`<h3>Definition instances (${definitions.length})</h3><ul>` + definitions.map(e =>
      `<li>${link(e.name, "deps")} <span class="muted">${esc(e.instanceOf ?? "")}</span></li>`).join("") + "</ul>");

  const rulesets = all.filter(e => e.kind === "RuleSet");
  if (rulesets.length)
    out.push(`<h3>RuleSets (${rulesets.length})</h3><ul>` + rulesets.map(e =>
      `<li>${link(e.name, "usedby")}${e.params ? `<span class="muted">(${esc(e.params.join(", "))})</span>` : ""} ${uses(e.name)}</li>`).join("") + "</ul>");

  const inline = all.filter(e => e.kind === "Instance" && e.usage === "#inline");
  if (inline.length)
    out.push(`<details${f ? " open" : ""}><summary><b>Inline instances (${inline.length})</b></summary><ul>` + inline.map(e =>
      `<li>${link(e.name, "usedby")} <span class="muted">${esc(e.instanceOf ?? "")}</span> ${uses(e.name)}</li>`).join("") + "</ul></details>");

  $("ov-list").innerHTML = out.join("") || "<p>Nothing matches.</p>";
}

// ---------- state in the URL ----------

function saveHash(push) {
  const p = { repo: $("repo").value.trim(), branch: $("branch").value.trim(), root: $("name").value.trim(), mode: $("mode").value,
    depth: $("depth").value, refs: $("refs").checked ? 1 : "", profiles: $("profiles").checked ? 1 : "", files: $("files").checked ? 1 : "",
    layout: state.layout === "auto" ? "" : state.layout };
  const hash = "#" + new URLSearchParams(Object.entries(p).filter(([, v]) => v !== ""));
  if (hash === location.hash) return;
  if (push) history.pushState(null, "", hash);
  else history.replaceState(null, "", hash);
}

function applyHash(p, defaults) {
  $("repo").value = p.get("repo") ?? (defaults ? DEFAULT_REPO : "");
  $("branch").value = p.get("branch") ?? "";
  $("name").value = p.get("root") ?? "";
  $("mode").value = p.get("mode") ?? "deps";
  $("depth").value = p.get("depth") ?? "";
  $("refs").checked = p.has("refs");
  $("profiles").checked = p.has("profiles");
  $("files").checked = (defaults && !location.hash) || p.has("files");
  state.layout = p.get("layout") in LAYOUTS ? p.get("layout") : "auto";
}

// Navigation pushes a history entry, so the browser's back button returns to the previous view.
function go(root, mode = "deps", extra = {}) {
  $("name").value = root;
  $("mode").value = mode;
  if ("depth" in extra) $("depth").value = extra.depth;
  if ("profiles" in extra) $("profiles").checked = extra.profiles;
  saveHash(true);
  render();
}

function loadFrom(repo, branch) {
  $("repo").value = repo;
  $("branch").value = branch;
  $("name").value = "";
  saveHash(true);
  loadGithub();
}

// ---------- events ----------

const hit = (f, ...values) => !f || values.some(v => v.toLowerCase().includes(f));

combo($("repo"), $("repo-menu"), {
  key: () => "static",
  fetch: async () => REPOS,
  groups: (data, f) => ({
    groups: data.map(g => ({ title: g.title, items: g.repos.filter(([name, repo]) => hit(f, name, repo))
      .map(([name, repo]) => ({ html: `${esc(name)} <span class="muted">${esc(repo)}</span>`, value: repo })) })),
    notes: ["Or type any public GitHub repository as owner/repo."],
  }),
  choose: repo => loadFrom(repo, ""),
  enter: text => loadFrom(text, ""),
});

combo($("branch"), $("branch-menu"), {
  key: () => (validRepo(normRepo($("repo").value)) ? normRepo($("repo").value) : null),
  fetch: branchOptions,
  groups: (data, f) => {
    const repo = normRepo($("repo").value);
    return {
      groups: [
        { items: f ? [] : [{ html: "<i>default branch</i>", value: { branch: "" } }] },
        { title: "Open pull requests", items: data.pulls.filter(x => hit(f, x.branch, x.title, `#${x.number}`)).map(x => ({
          html: `#${x.number} ${esc(x.title)} <span class="muted">${x.repo !== repo ? esc(x.repo) + ":" : ""}${esc(x.branch)}</span>`,
          value: { branch: x.branch, repo: x.repo } })) },
        { title: "Branches", items: data.branches.filter(x => hit(f, x)).map(x => ({ html: esc(x), value: { branch: x } })) },
      ],
      notes: data.truncated ? ["Only the first 100 branches are listed. You can type any branch name."] : [],
    };
  },
  choose: v => loadFrom(v.repo ?? normRepo($("repo").value), v.branch),
  enter: text => loadFrom(normRepo($("repo").value), text),
});

$("folder").addEventListener("change", ev => loadFolder(ev.target.files));
$("load").addEventListener("click", () => { $("name").value = ""; saveHash(true); loadGithub(); });
$("home").addEventListener("click", () => go("", "deps", { depth: "" }));
for (const id of ["name", "mode", "depth", "refs", "profiles", "files"]) $(id).addEventListener("change", () => { saveHash(true); render(); });

$("graph").addEventListener("click", ev => {
  const zoom = ev.target.closest("[data-zoom]")?.dataset.zoom;
  if (zoom) return ({ in: state.pan.zoomIn, out: state.pan.zoomOut, fit: state.pan.fit })[zoom]();
  const name = nodeName(ev.target);
  if (name) return pick(name);
  const a = ev.target.closest("[data-go]");
  if (a) go(a.dataset.go, a.dataset.mode, a.dataset.profiles ? { profiles: true, depth: "1" } : { depth: "" });
});

// A double click moves the diagram to that box and keeps the other settings.
$("graph").addEventListener("dblclick", ev => {
  const name = nodeName(ev.target);
  if (name && name !== $("name").value.trim()) go(name, $("mode").value);
});

$("graph").addEventListener("change", ev => {
  if (ev.target.id !== "layout") return;
  state.layout = ev.target.value;
  saveHash(true);
  render();
});

let hovered = null;
$("graph").addEventListener("mouseover", ev => {
  const name = nodeName(ev.target) ?? null;
  if (name !== hovered) highlightLines((hovered = name));
});
$("graph").addEventListener("mouseleave", () => highlightLines((hovered = null)));
$("side").addEventListener("mouseover", ev => {
  const links = ev.target.closest("#view [data-links]")?.dataset.links;
  highlightBoxes(links ? links.split(" ") : []);
});
$("side").addEventListener("mouseleave", () => highlightBoxes([]));

$("side").addEventListener("click", ev => {
  const copy = ev.target.closest("[data-copy]");
  if (copy) {
    navigator.clipboard.writeText(state.copy).then(() => {
      copy.innerHTML = CHECK_ICON;
      setTimeout(() => { copy.innerHTML = COPY_ICON; }, 1200);
    }, () => { copy.title = "This browser blocked copying"; });
    return;
  }
  const tab = ev.target.closest("[data-view]");
  if (tab) { state.view = tab.dataset.view; return showView($("side").dataset.name); }
  const a = ev.target.closest("[data-pick]");
  if (a && entity(a.dataset.pick)) return pick(a.dataset.pick);
  const b = ev.target.closest("[data-root]");
  if (b) go(b.dataset.root, b.dataset.mode, { depth: "" });
});

window.addEventListener("popstate", () => {
  applyHash(new URLSearchParams(location.hash.slice(1)), false);
  if ($("repo").value.trim() && currentSource() !== state.loaded) loadGithub();
  else render();
});

// ---------- start ----------

$("legend").insertAdjacentHTML("beforeend", Object.entries(LINK_STYLES).map(([kind, { style, title }]) => {
  const svgStyle = style.replace(/,/g, ";") + (kind === "ref" ? ";stroke-dasharray:2 3" : "");
  return `<span class="arrow" title="${esc(title)}"><svg width="26" height="8"><line x1="0" y1="4" x2="26" y2="4" style="${svgStyle}"/></svg>${esc(kind)}</span>`;
}).join(""));

const startHash = new URLSearchParams(location.hash.slice(1));
applyHash(startHash, true);
// Shared links name a repository and load right away. Otherwise wait for the user.
if (startHash.has("repo")) loadGithub();
else {
  intro();
  status("Click Load to read the FSH of this repository.");
}
