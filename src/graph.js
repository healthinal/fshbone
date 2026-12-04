// Links between definitions, traversal and the Mermaid text of a diagram.
//
// Link labels:
//   "insert"                 insert of a RuleSet without instance arguments
//   <RuleSet name>           an instance passed to a parameterized RuleSet, such as Entry(Pat-001)
//   "entry", "contained", "inline"   an instance assigned by name
//   "param"                  use of a parameterized RuleSet whose arguments are instances. Counts as a use, not as a part
//   "ref"                    Reference(), optional
//   "profile"                InstanceOf, optional

const OPTIONAL = new Set(["ref", "profile"]);

// Counts towards "used by".
export const isUse = label => !OPTIONAL.has(label);
// Part of what something is built from.
export const isPart = label => isUse(label) && label !== "param";

function follows(label, { refs, profiles, reverse }) {
  if (label === "ref") return refs;
  if (label === "profile") return profiles;
  if (label === "param") return reverse;
  return true;
}

// SUSHI's default Usage is #example.
export const isExample = e => e.kind === "Instance" && (!e.usage || e.usage === "#example");

export function buildModel({ entities, aliases }) {
  const isInstance = n => entities[n]?.kind === "Instance";
  const resolve = token => {
    const n = token.replace(/^\$/, "").replace(/^urn:uuid:/, "");
    return isInstance(n) ? n : aliases[token] ?? null;
  };
  // Reference() points to a resource id. SUSHI uses the instance name when there is no "* id =".
  // When several instances share an id, an #inline one refers to an #inline one in the same document, a published one to a published copy.
  const inline = n => entities[n]?.usage === "#inline";
  const byId = {};
  for (const e of Object.values(entities)) if (e.kind === "Instance") (byId[e.id ?? e.name] ??= []).push(e.name);
  const resolveRef = (source, token) => {
    const ids = byId[token];
    return ids ? ids.find(n => inline(n) === inline(source)) ?? ids[0] : resolve(token);
  };

  // lines: source -> file line -> names that line links to
  const edges = {}, rev = {}, lines = {};
  const add = (s, t, l, line) => {
    if (s === t) return;
    (edges[s] ??= {})[t] ??= l;
    if (line) ((lines[s] ??= {})[line] ??= []).push(t);
  };
  for (const e of Object.values(entities)) {
    for (const [line, ins] of Object.entries(e.inserts)) {
      const targets = (ins.args ?? []).map(resolve).filter(Boolean);
      targets.forEach(t => add(e.name, t, ins.name, line));
      if (entities[ins.name]) add(e.name, ins.name, targets.length ? "param" : "insert", line);
    }
    for (const a of e.assigns) {
      if (isInstance(a.target)) add(e.name, a.target, /contained/.test(a.path) ? "contained" : /resource/.test(a.path) ? "entry" : "inline", a.line);
    }
    for (const r of e.refs) {
      const t = resolveRef(e.name, r.token);
      if (t) add(e.name, t, "ref", r.line);
    }
    if (e.instanceOf && entities[e.instanceOf]) add(e.name, e.instanceOf, "profile", e.instanceOfLine);
  }
  for (const [s, ts] of Object.entries(edges))
    for (const [t, l] of Object.entries(ts)) (rev[t] ??= {})[s] = l;

  const instancesOf = {};
  for (const e of Object.values(entities)) if (e.kind === "Instance" && e.instanceOf) (instancesOf[e.instanceOf] ??= []).push(e.name);

  return { entities, edges, rev, lines, instancesOf };
}

export const usedBy = (model, n) => Object.values(model.rev[n] ?? {}).filter(isUse).length;
export const parts = (model, n) => Object.values(model.edges[n] ?? {}).filter(isPart).length;

// opts: { reverse, depth, refs, profiles }
export function reachable(model, start, opts) {
  const edges = opts.reverse ? model.rev : model.edges;
  const seen = new Map([[start, 0]]), queue = [start];
  while (queue.length) {
    const n = queue.shift();
    if (opts.depth && seen.get(n) >= opts.depth) continue;
    for (const [t, l] of Object.entries(edges[n] ?? {})) {
      if (!follows(l, opts) || seen.has(t)) continue;
      seen.set(t, seen.get(n) + 1);
      queue.push(t);
    }
  }
  return [...seen.keys()];
}

// The first box on the shortest path of links from one definition to another.
export function firstStep(model, from, to) {
  const first = new Map(Object.keys(model.edges[from] ?? {}).map(t => [t, t]));
  const queue = [...first.keys()];
  while (queue.length) {
    const n = queue.shift();
    if (n === to) return first.get(n);
    for (const t of Object.keys(model.edges[n] ?? {})) {
      if (t === from || first.has(t)) continue;
      first.set(t, first.get(n));
      queue.push(t);
    }
  }
  return null;
}

// Instances that contain the given one and are published on their own, following parts upwards.
export function publishedParents(model, name, isPublished) {
  const seen = new Set([name]), queue = [name], found = [];
  while (queue.length) {
    for (const [s, l] of Object.entries(model.rev[queue.shift()] ?? {})) {
      if (!isPart(l) || seen.has(s) || model.entities[s]?.kind !== "Instance") continue;
      seen.add(s);
      if (isPublished(s)) found.push(s); else queue.push(s);
    }
  }
  return found;
}

// SUSHI replaces {param} in the RuleSet body with the argument text.
export function substitute(ruleSet, args) {
  let body = ruleSet.source.slice(1).join("\n");
  ruleSet.params.forEach((p, i) => { body = body.split(`{${p}}`).join(args[i] ?? ""); });
  return body.split("\n");
}

// How each kind of link is drawn. The colors match the boxes they usually point to.
export const LINK_STYLES = {
  entry: { arrow: "-->", style: "stroke:#334155,stroke-width:1.5px", title: "Bundle entry or RuleSet argument" },
  contained: { arrow: "==>", style: "stroke:#334155,stroke-width:3px", title: "contained" },
  inline: { arrow: "-->", style: "stroke:#94a3b8,stroke-width:1.5px", title: "instance assigned by name" },
  insert: { arrow: "-->", style: "stroke:#d97706,stroke-width:1.5px", title: "RuleSet insert" },
  ref: { arrow: "-.->", style: "stroke:#94a3b8,stroke-width:1px", title: "Reference()" },
  profile: { arrow: "-->", style: "stroke:#15803d,stroke-width:1px,stroke-dasharray:6 4", title: "InstanceOf" },
};

const linkKind = label =>
  label === "insert" || label === "param" ? "insert" : label in LINK_STYLES ? label : "entry";

const label = s => String(s).replace(/"/g, "#quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Returns the Mermaid text and the node ids by name.
export function chart(model, root, nodes, opts, direction) {
  const { entities } = model;
  const ids = new Map([...nodes].sort().map((n, i) => [n, "n" + i]));
  const out = [`flowchart ${direction}`];
  const node = n => {
    const e = entities[n], id = ids.get(n);
    if (e.kind === "RuleSet") return `${id}(["${label(n + (e.params ? `(${e.params.join(", ")})` : ""))}"])`;
    if (e.kind !== "Instance") return `${id}[["${label(n)}<br/><small>${e.kind}</small>"]]`;
    const sub = e.instanceOf ? `<br/><small>${label(e.instanceOf)}</small>` : "";
    return `${id}["${label(n)}${sub}"]`;
  };
  if (opts.files) {
    const byFile = {};
    for (const n of nodes) (byFile[entities[n].file] ??= []).push(n);
    const boxes = {};
    for (const [f, ns] of Object.entries(byFile)) {
      const stem = f.split("/").pop().replace(/\.fsh$/, "");
      // Files that hold only the instance they are named after share one box per directory.
      const key = ns.length === 1 && ns[0] === stem ? f.replace(/[^/]+$/, "<name>.fsh") : f;
      (boxes[key] ??= []).push(...ns);
    }
    Object.keys(boxes).sort().forEach((f, i) =>
      out.push(`  subgraph f${i}["${label(f)}"]`, ...boxes[f].sort().map(n => "    " + node(n)), "  end"));
  } else {
    for (const n of [...nodes].sort()) out.push("  " + node(n));
  }
  // Mermaid numbers links in the order they are written, and linkStyle refers to those numbers.
  const byKind = {};
  let count = 0;
  for (const s of [...nodes].sort())
    for (const [t, l] of Object.entries(model.edges[s] ?? {})) {
      // A "param" link is only drawn into the RuleSet the diagram starts from.
      if (!nodes.has(t) || !follows(l, { ...opts, reverse: t === root })) continue;
      const kind = linkKind(l);
      out.push(`  ${ids.get(s)} ${LINK_STYLES[kind].arrow} ${ids.get(t)}`);
      (byKind[kind] ??= []).push(count++);
    }
  for (const [kind, links] of Object.entries(byKind)) out.push(`  linkStyle ${links.join(",")} ${LINK_STYLES[kind].style}`);
  out.push(
    "  classDef root stroke-width:3px",
    "  classDef example fill:#dbeafe,stroke:#1d4ed8",
    "  classDef inline fill:#f1f5f9,stroke:#64748b",
    "  classDef ruleset fill:#fef3c7,stroke:#b45309",
    "  classDef definition fill:#dcfce7,stroke:#15803d");
  for (const n of nodes) {
    const e = entities[n];
    const cls = e.kind === "RuleSet" ? "ruleset" : e.kind !== "Instance" ? "definition" : isExample(e) ? "example" : "inline";
    out.push(`  class ${ids.get(n)} ${cls}`);
  }
  out.push(`  class ${ids.get(root)} root`);
  return { text: out.join("\n"), ids };
}
