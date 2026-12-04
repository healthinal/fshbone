// Reads FSH with the lexer and parser that SUSHI generates from its grammar.
import antlr4 from "antlr4";
import LexerModule from "fsh-sushi/dist/import/generated/FSHLexer.js";
import ParserModule from "fsh-sushi/dist/import/generated/FSHParser.js";

const FSHLexer = LexerModule.default ?? LexerModule;
const FSHParser = ParserModule.default ?? ParserModule;

const KINDS = {
  instance: "Instance", ruleSet: "RuleSet", paramRuleSet: "RuleSet", profile: "Profile", extension: "Extension",
  logical: "Logical", resource: "Resource", valueSet: "ValueSet", codeSystem: "CodeSystem", invariant: "Invariant", mapping: "Mapping",
};

const ruleName = ctx => FSHParser.ruleNames[ctx.ruleIndex];
const unquote = t => { try { return JSON.parse(t); } catch { return t.slice(1, -1); } };
const cleanParam = t => t.trim().replace(/[,)]$/, "").trim().replace(/^\[\[([\s\S]*)\]\]$/, "$1").trim();

// The STAR token includes the preceding newline(s).
function ruleLine(ctx) {
  const star = ctx.start;
  return star.line + (star.text.match(/\n/g) || []).length;
}

function paramRef(ref) {
  return {
    name: ref.PARAM_RULESET_REFERENCE().getText().trim().replace(/\($/, "").trim(),
    args: [...ref.parameter(), ref.lastParameter()].map(p => cleanParam(p.getText())),
  };
}

function walk(ctx, visit) {
  for (const c of ctx.children ?? []) {
    if (c.ruleIndex === undefined) continue;
    if (visit(c) !== false) walk(c, visit);
  }
}

function parseFile(file, aliases) {
  const errors = [];
  const listener = {
    syntaxError: (recognizer, symbol, line, col, msg) => errors.push({ file: file.path, line, msg }),
    reportAmbiguity() {}, reportAttemptingFullContext() {}, reportContextSensitivity() {},
  };
  // Like SUSHI: the grammar only tokenizes a comment followed by a newline, so a comment at the end of a file needs one.
  const lexer = new FSHLexer(new antlr4.InputStream(file.text.endsWith("\n") ? file.text : file.text + "\n"));
  lexer.removeErrorListeners(); lexer.addErrorListener(listener);
  const parser = new FSHParser(new antlr4.CommonTokenStream(lexer));
  parser.removeErrorListeners(); parser.addErrorListener(listener);
  const doc = parser.doc();
  const lines = file.text.split(/\r?\n/);
  const entities = [];
  let pendingAliases = [];

  for (const wrapper of doc.entity()) {
    const ctx = wrapper.children?.[0];
    if (!ctx) continue;
    const rule = ruleName(ctx);
    if (rule === "alias") {
      pendingAliases.push(ctx.name().getText());
      continue;
    }
    const kind = KINDS[rule];
    if (!kind) continue;
    let name, params = null;
    if (rule === "ruleSet") name = ctx.RULESET_REFERENCE().getText().trim();
    else if (rule === "paramRuleSet") ({ name, args: params } = paramRef(ctx.paramRuleSetRef()));
    else name = ctx.name().getText();

    const e = { name, kind, path: file.path, file: file.path, line: ctx.start.line, endLine: null, params, id: null, instanceOf: null, usage: null, title: null,
      inserts: {}, assigns: [], refs: [], source: [], instanceOfLine: null };
    e.source = lines.slice(e.line - 1, ctx.stop ? ctx.stop.line : ctx.start.line);
    while (e.source.length && !e.source.at(-1).trim()) e.source.pop();
    e.endLine = e.line + e.source.length - 1;

    if (rule === "instance") {
      for (const m of ctx.instanceMetadata()) {
        if (m.instanceOf()) { e.instanceOf = m.instanceOf().name().getText(); e.instanceOfLine = m.start.line; }
        if (m.usage()) e.usage = m.usage().CODE().getText();
        if (m.title()) e.title = unquote(m.title().STRING().getText());
      }
      // Aliases written right before an instance, such as urn:uuid aliases for Bundle fullUrls, stand for that instance.
      for (const alias of pendingAliases) aliases[alias] = name;
      pendingAliases = [];
    }
    if (ctx.sdMetadata) for (const m of ctx.sdMetadata()) if (m.title()) e.title = unquote(m.title().STRING().getText());

    if (rule === "paramRuleSet") {
      // SUSHI parses this body only after substituting the parameters, so look for insert rules in the raw text.
      e.source.forEach((text, i) => {
        const m = text.match(/^\s*\*\s*(?:\S+\s+)?insert\s+([^\s(]+)\s*(?:\((.*)\))?\s*$/);
        if (m) e.inserts[e.line + i] = { name: m[1], args: m[2] == null ? null : m[2].split(/,(?![^\[]*\]\])/).map(cleanParam) };
      });
    } else {
      walk(ctx, c => {
        const r = ruleName(c);
        if (r === "insertRule" || r === "codeInsertRule") {
          const p = c.paramRuleSetRef();
          e.inserts[ruleLine(c)] = p ? paramRef(p) : { name: c.RULESET_REFERENCE().getText().trim(), args: null };
          return false;
        }
        if (r === "fixedValueRule" && c.path().getText() === "id") e.id = unquote(c.value().getText());
        if (r === "fixedValueRule" && c.value().name()) e.assigns.push({ path: c.path().getText(), target: c.value().name().getText(), line: ruleLine(c) });
        if (r === "reference" || r === "referenceType") {
          const inner = c.REFERENCE().getText().replace(/^Reference\s*\(/, "").replace(/\)$/, "");
          e.refs.push(...inner.split(/\s+or\s+/).map(s => ({ token: s.trim(), line: c.start.line })));
        }
      });
    }
    entities.push(e);
  }
  return { entities, errors };
}

// files: [{ path, text }]. Returns the definitions by name, the aliases that name instances, and syntax errors.
export function parseFiles(files) {
  const entities = {}, aliases = {}, issues = [];
  for (const f of files) {
    const { entities: list, errors } = parseFile(f, aliases);
    for (const e of list) entities[e.name] = e;
    issues.push(...errors);
  }
  // Show paths relative to the common FSH folder. path keeps the full one.
  const prefix = files.every(f => f.path.startsWith("input/fsh/")) ? "input/fsh/" : "";
  for (const e of Object.values(entities)) e.file = e.file.slice(prefix.length);
  return { entities, aliases, issues };
}
