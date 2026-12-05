#!/usr/bin/env node
'use strict';
// The guide page: everything in the kit on one page, built from the repo so it cannot go stale.
//   node scripts/guide.js            write docs/guide.html (one offline file)
//   node scripts/guide.js --json     print the same data as JSON (nothing is committed: no tool reads it, so it is made on demand)
//   node scripts/guide.js --check    exit 1 when docs/guide.html or the generated block of guards/README.md is out of date, or the repo breaks a rule of the page
// What it reads: frontmatter of skills, guides and roles; the rule files' exports (incl. `covers`); roles.json and models.json; the eval cases (incl.
// the mechanics cases' `covers`) and baseline; vendor/sources.json; the decision records; the READMEs' tables; guards/layers.json; the check scripts'
// exported CHECKED lists; the tamper seal's file list. A skill with no one-line description (or one over several lines), a folder no tab claims, a
// claim that names something that does not name the item back: the build fails and says so. "What enforces it" is derived (see "what enforces an
// item" below); what has no owner is in scripts/guide-enforcement.json, each entry with a why and each verified. Offline, no dependencies, Node 18+.
const fs = require('fs'); const path = require('path'); const cp = require('child_process');
const KIT = path.resolve(__dirname, '..');
const MAX_DESC = 200; const TAGS = ['any task', 'code only'];
const TAB_IDS = ['workflow', 'team', 'guides', 'guards', 'factory', 'evals', 'vendor', 'decisions', 'repo'];
const TITLES = { workflow: 'workflow', team: 'team', guides: 'guides', guards: 'guards', factory: 'factory', evals: 'evals', vendor: 'vendor', decisions: 'decisions', repo: 'repo' };
const QUESTION = {
  workflow: 'Which phases does one task pass, in what order?', team: 'Who does what, on which model, and who may review?', guides: 'How-to guides loaded as skills, by the kind of task.',
  guards: 'What is blocked when a step is skipped?', factory: 'Where does work come from, and where does it go?', evals: 'Did a change to the kit help?',
  vendor: 'Other people\'s skills: copied where the license allows, linked otherwise.', decisions: 'Why the kit is built the way it is.', repo: 'Everything else in the repo: scripts, tests, docs, the installed copy.',
};
const FACET = { workflow: '', team: 'model · effort', guides: '', guards: 'event', factory: '', evals: 'level · baseline', vendor: 'license', decisions: 'date', repo: '' };
/** Which folders each tab claims. tree: the folder and everything under it; otherwise only the folder itself. Every folder of the repo
 *  must be claimed by exactly one tab (findClaims), so a new top-level folder fails the build until it is given a tab. */
const CLAIMS = {
  workflow: [{ p: 'workflow', tree: true }], team: [{ p: 'team', tree: true }], guides: [{ p: 'guides', tree: true }], guards: [{ p: 'guards', tree: true }],
  factory: [{ p: 'factory', tree: true }], evals: [{ p: 'evals', tree: true }], vendor: [{ p: 'vendor', tree: true }], decisions: [{ p: 'docs/decisions', tree: true }],
  repo: [{ p: 'scripts', tree: true }, { p: 'test', tree: true }, { p: 'chat-pack', tree: true }, { p: 'projects', tree: true }, { p: '.claude', tree: true }, { p: '.github', tree: true }, { p: 'docs' }],
};
/** The folders that are not a part: one line each (a small mapping, as the ticket allows). A folder missing here fails the build. */
const OTHER = {
  'scripts': 'Checks and generators that run on the sources: decisions, facts scan, vendor, this guide, and the installer\'s parts.',
  'test': 'The kit\'s own tests (node:test), one folder per part; node run-tests.js runs them all.',
  'docs': 'The kit\'s decision records and this guide page.',
  '.claude': 'The kit installed into this repo (node install.js --home), so it works right after a clone.',
  '.github': 'CI: the workflow that runs the tests and checks on Linux and Windows for every pull request and push to main.',
  'chat-pack': 'The project-rules template for Claude app chats (the pack itself is built by node install.js --chat).',
  'projects': 'Your projects when the kit is a home repo; gitignored, each has its own remote.',
};
const SKIP_DIRS = new Set(['.git', 'node_modules', '.flow']);
const IGNORED = ['evals/results']; // gitignored output, may or may not exist

const rd = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { return null; } };
const fwd = (p) => String(p).replace(/\\/g, '/');
const nl = (t) => String(t == null ? '' : t).replace(/\r\n/g, '\n');
const uniq = (a) => Array.from(new Set(a));
const dirs = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort(); } catch (e) { return []; } };
const files = (d, re) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isFile() && (!re || re.test(e.name))).map((e) => e.name).sort(); } catch (e) { return []; } };
const exists = (f) => { try { return fs.existsSync(f); } catch (e) { return false; } };

/** Frontmatter as key: value; a value may continue on indented lines (YAML folded or plain), joined with spaces. `.lines[key]` is how many
 *  lines the value took in the file: describe() refuses a description that is not on one line. */
function front(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(String(text || '')); const meta = {}; if (!m) return meta;
  const lines = m[1].split(/\r?\n/); Object.defineProperty(meta, 'lines', { value: {}, enumerable: false });
  for (let i = 0; i < lines.length; i++) {
    const k = /^([A-Za-z][\w-]*):[ \t]*(.*)$/.exec(lines[i]); if (!k) continue;
    let v = /^[>|][-+]?$/.test(k[2].trim()) ? '' : k[2].trim(); let n = v ? 1 : 0;
    while (i + 1 < lines.length && /^[ \t]+\S/.test(lines[i + 1])) { v = (v + ' ' + lines[++i].trim()).trim(); n++; }
    meta[k[1]] = v.replace(/^(["'])(.*)\1$/, '$2'); meta.lines[k[1]] = n;
  }
  return meta;
}
/** One line for a row. strict (the kit's own items): empty, over 200 characters or with a line break is a problem. Otherwise (third-party
 *  text, or the two skills whose triggers need their length): the first sentence, cut at 200. Returns { text, full }. */
function describe(raw, strict, who, problems, lines) {
  const full = String(raw == null ? '' : raw);
  if (strict) {
    if (!full.trim()) problems.push(who + ': no one-line description'); else if (lines > 1) problems.push(who + ': the description spans ' + lines + ' lines in its frontmatter (write it on one line)'); else if (/[\r\n]/.test(full)) problems.push(who + ': the description has a line break');
    else if (full.trim().length > MAX_DESC) problems.push(who + ': the description is ' + full.trim().length + ' characters, the limit is ' + MAX_DESC);
    return { text: full.trim(), full: full.trim() };
  }
  const d = full.replace(/\s+/g, ' ').trim(); if (!d) { problems.push(who + ': no one-line description'); return { text: '', full: '' }; }
  let first = d.split(/(?<=[.!?])\s+/)[0];
  if (first.length > MAX_DESC) first = first.slice(0, MAX_DESC - 1).replace(/\s+\S*$/, '') + '…';
  return { text: first, full: d };
}
/** The first sentence of a file's header comment (after 'use strict'), for scripts and code that carry no frontmatter. */
function headerSentence(text) {
  const out = []; for (const l of nl(text).split('\n')) { if (/^'use strict';?\s*$/.test(l) || /^#!/.test(l)) continue; const m = /^\/\/ ?(.*)$/.exec(l); if (!m) break; out.push(m[1].trim()); }
  const joined = out.join(' ').replace(/\s+/g, ' ').trim(); const m = /^(.*?[.!?])(\s|$)/.exec(joined); return m ? m[1] : joined;
}
/** A markdown table's rows after the header line that matches `head`: [[cell, ...]]. */
function tableAfter(text, head) {
  const lines = nl(text).split('\n'); const i = lines.findIndex((l) => head.test(l)); if (i < 0) return [];
  const rows = []; for (let k = i + 2; k < lines.length && /^\|/.test(lines[k]); k++) rows.push(lines[k].replace(/^\|\s*|\s*\|\s*$/g, '').split(/ \| /).map((c) => c.trim()));
  return rows;
}
const plain = (s) => String(s || '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\*\*/g, '');

// ---- what enforces an item ----
// Three kinds of evidence, never mixed (the legend on the page says it once):
//   enforced  a hook rule, a seal, the independence guard, a receipt requirement or a Level 1 mechanics case: something blocks, refuses, fails or records
//   coverage  a Level 1 coverage case: the reviewer's checklist names it; nothing fails if the model misses it
//   form      a --check script validates only its shape or sync
// An item with none of them is "instruction only". Code, hook rules and eval cases are the means, not instructions: "implementation", counted nowhere.
// Every claim has an owner that can be checked: a rule's or a mechanics case's `covers` list (repo paths, validated), the kit-tamper seal's real file list,
// a check script's exported CHECKED.reads. scripts/guide-enforcement.json keeps only what has no owner, each with a "why", and every entry is verified.
const STATES = ['enforced', 'coverage', 'form', 'instruction', 'implementation', 'agents'];
const label = {
  rule: (id, ev) => ({ type: 'rule', id, label: 'rule ' + id, title: 'hook rule ' + id + (ev ? ' (' + ev + ')' : '') }),
  off: (id) => ({ type: 'off', id, label: 'rule ' + id + ' · off by default', title: 'rule ' + id + ' is off unless switched on' }),
  offSelf: (id) => ({ type: 'off', id, label: 'off by default', title: 'rule ' + id + ' is off unless agentio.config.json switches it on' }),
  case: (id) => ({ type: 'case', id, label: 'case ' + id, title: 'Level 1 mechanics case ' + id }),
  seal: (id) => ({ type: 'seal', id, label: 'seal kit', title: 'tamper seal ' + id }),
  coverage: (id) => ({ type: 'coverage', id, label: 'coverage ' + id, title: 'Level 1 coverage case ' + id }),
  form: (c) => ({ type: 'check', id: c.id, label: 'form ' + c.cmd.replace(/^node /, ''), title: c.cmd }),
};
const dedupe = (a) => { const seen = new Set(); return a.filter((x) => { const k = x.type + ':' + x.id; if (seen.has(k)) return false; seen.add(k); return true; }); };
/** A cover names an item when it is the item's path or a folder above it. */
const covers = (cover, p) => cover === p || p.startsWith(cover.replace(/\/$/, '') + '/');
/** The check scripts that give form evidence, each with the file that exports CHECKED = { cmd, reads }. */
const CHECKERS = [
  { id: 'guides/lib.js', file: 'guides/lib.js' }, { id: 'team/lib.js', file: 'team/lib.js' }, { id: 'install.js', file: 'scripts/install/check.js' }, { id: 'factory/contents.js', file: 'factory/contents.js' },
  { id: 'scripts/vendor.js', file: 'scripts/vendor.js' }, { id: 'scripts/decisions.js', file: 'scripts/decisions.js' }, { id: 'guards/context.js', file: 'guards/context.js' }, { id: 'evals/check.js', file: 'evals/lib.js' },
];
const KIT_SEAL = 'workflow/hooks/flow-kit.js';
const sourcesOf = (root, a) => a.map((p) => { const r = rd(path.join(root, p)); return r === null ? '' : r; }).join('\n');

/** Everything the build reads, loaded once: the rules, the eval cases, the check scripts, the seal's file list, the declared map. */
function context(root, opts, problems) {
  const L = require(path.join(root, 'guards', 'launch.js')); const E = require(path.join(root, 'evals', 'lib.js'));
  const rules = L.listRules(); const cases = E.loadCases(); for (const p of cases.problems) problems.push('eval case ' + p.file + ': ' + p.why);
  const allCases = [].concat(cases.mechanics, cases.review, cases.full); const ids = { rule: new Set(rules.map((r) => r.id)), case: new Set(cases.mechanics.map((c) => c.id)) };
  const here = (p) => exists(path.join(root, p));
  for (const r of rules) for (const c of r.covers || []) if (!here(c)) problems.push('guards/rules/' + r.id + '.js: covers "' + c + '", which does not exist');
  for (const c of cases.mechanics) {
    for (const p of c.covers || []) if (!here(p)) problems.push(c.file + ': covers "' + p + '", which does not exist');
    for (const s of c.steps || []) { const b = s && s.expect && s.expect.blocked; if (typeof b === 'string' && !(c.covers || []).includes('guards/rules/' + b + '.js')) problems.push(c.file + ': expects rule "' + b + '" to block but does not cover guards/rules/' + b + '.js'); }
  }
  const checkers = CHECKERS.map((k) => { let c = null; try { c = require(path.join(root, k.file)).CHECKED; } catch (e) { /* reported below */ } if (!c || !Array.isArray(c.reads) || !c.cmd) { problems.push(k.file + ' does not export CHECKED = { cmd, reads } (what its --check reads)'); return null; }
    for (const p of c.reads) if (!here(p) && p !== '.claude' && p !== '.gitignore') problems.push(k.file + ': CHECKED.reads names "' + p + '", which does not exist');
    return { id: k.id, cmd: c.cmd, reads: c.reads }; }).filter(Boolean);
  let sealed = []; try { sealed = require(path.join(root, KIT_SEAL)).kitFiles().map((f) => fwd(path.relative(root, f))); } catch (e) { problems.push(KIT_SEAL + ': ' + e.message); }
  let declared = {}; const dt = rd(path.join(root, 'scripts', 'guide-enforcement.json'));
  if (dt === null) problems.push('scripts/guide-enforcement.json is missing'); else { try { declared = JSON.parse(dt); } catch (e) { problems.push('scripts/guide-enforcement.json is not valid JSON (' + e.message + ')'); } }
  return { root, opts: opts || {}, problems, L, E, rules, cases, allCases, ids, checkers, sealed, declared: declared.enforced || {}, used: new Set() };
}
/** A folder is sealed when every file under it (but a test folder) is on the tamper seal's list; a file when it is on the list. */
function sealedPath(cx, p) {
  if (cx.sealed.includes(p)) return true;
  const abs = path.join(cx.root, p); let st = null; try { st = fs.statSync(abs); } catch (e) { return false; } if (!st.isDirectory()) return false;
  const mine = []; (function walk(rel) { for (const e of fs.readdirSync(path.join(cx.root, rel), { withFileTypes: true })) { if (e.isDirectory()) { if (e.name !== 'test') walk(rel + '/' + e.name); } else mine.push(rel + '/' + e.name); } })(p);
  return mine.length > 0 && mine.every((f) => cx.sealed.includes(f));
}
/** One hand-made claim "rule:<id>", "case:<id>", "check:<script>" or "seal:<file>", checked against what it names: does the owner's own list name `target`? */
function verify(cx, spec, who, target) {
  const m = /^(rule|case|check|seal|code):(.+)$/.exec(String(spec)); const bad = (why) => { cx.problems.push(who + ': ' + why); return null; };
  if (!m) return bad('claim "' + spec + '" is not rule:<id>, case:<id>, check:<script> or seal:<file>');
  const [, type, id] = m;
  if (type === 'code') return bad('code is implementation, not evidence: "' + spec + '" cannot be a claim');
  if (type === 'rule') {
    const r = cx.rules.find((x) => x.id === id); if (!r) return bad('enforced by rule "' + id + '", which does not exist (guards/rules/)');
    if (!(r.covers || []).some((c) => covers(c, target)) && !sourcesOf(cx.root, ['guards/rules/' + id + '.js']).includes(target)) return bad('rule "' + id + '" does not cover ' + target + ' (its covers list and its source do not name it)');
    return r.defaultOn ? label.rule(id, [].concat(r.event).join(', ')) : label.off(id);
  }
  if (type === 'case') {
    const c = cx.cases.mechanics.find((x) => x.id === id); if (!c) return bad('enforced by case "' + id + '", which is not a Level 1 mechanics case (evals/cases/mechanics/)');
    if (!(c.covers || []).some((p) => covers(p, target))) return bad('case "' + id + '" does not cover ' + target + ' (its covers list does not name it)');
    return label.case(id);
  }
  if (type === 'seal') { if (id !== KIT_SEAL) return bad('seal "' + id + '" is not the tamper seal (' + KIT_SEAL + ')'); if (!sealedPath(cx, target)) return bad('seal "' + id + '" does not cover ' + target + ' (it is not on the seal\'s file list)'); return label.seal(id); }
  const k = cx.checkers.find((x) => x.id === id); if (!k) return bad('check "' + id + '" is not one of ' + cx.checkers.map((x) => x.id).join(', '));
  if (!k.reads.some((p) => covers(p, target))) return bad('check "' + id + '" does not read ' + target + ' (its CHECKED.reads does not name it)');
  return label.form(k);
}
/** The evidence of one item, from every owner: { enforced, coverage, form, off } (chips). impl: code, a rule or an eval case: only the mechanics cases that test it. */
function gather(cx, it, extra) {
  const enforced = []; const form = []; const off = []; const folder = it.kind === 'folder';
  const hit = (cover) => covers(cover, it.path) || (folder && cover.startsWith(it.path + '/'));
  for (const c of cx.cases.mechanics) if ((c.covers || []).some((p) => covers(p, it.path))) enforced.push(label.case(c.id));
  if (!it.impl) {
    for (const r of cx.rules) if ((r.covers || []).some((c) => covers(c, it.path))) (r.defaultOn ? enforced : off).push(r.defaultOn ? label.rule(r.id, [].concat(r.event).join(', ')) : label.off(r.id));
    if (it.kind !== 'folder' && sealedPath(cx, it.path)) enforced.push(label.seal(KIT_SEAL));
    for (const k of cx.checkers) if (k.reads.some(hit)) form.push(label.form(k));
    const decl = cx.declared[it.id]; if (decl !== undefined) cx.used.add(it.id);
    for (const e of decl || []) {
      const o = typeof e === 'string' ? { ref: e } : e; const ch = verify(cx, o.ref, it.id, o.via || it.path);
      if (!o.why || String(o.why).length < 20) cx.problems.push(it.id + ': the claim "' + o.ref + '" needs a "why" (what has no owner to hold it)');
      if (ch) (ch.type === 'check' ? form : ch.type === 'off' ? off : enforced).push(ch);
    }
  }
  return { enforced: dedupe(enforced), coverage: dedupe((extra && extra.coverage) || []), form: dedupe(form), off: dedupe(off.concat(it.kind === 'rule' && !(extra && extra.ruleOn) ? [label.offSelf(it.name)] : [])) };
}

function makeItem(cx, tab, o) {
  const who = tab + '/' + o.name; const d = o.desc;
  if (!TAGS.includes(o.tag)) cx.problems.push(who + ': tag must be "any task" or "code only", got "' + o.tag + '"');
  const it = { id: who, tab, name: o.name, description: d.text, full: d.full === d.text ? '' : d.full, tag: o.tag, facet: o.facet || '', kind: o.kind, size: o.size == null ? null : o.size, install: o.install,
    path: fwd(o.path), group: o.group || '', detail: o.detail || [], impl: !!o.impl };
  const e = gather(cx, it, { coverage: o.coverage, ruleOn: o.ruleOn });
  Object.assign(it, { enforced: e.enforced, coverage: e.coverage, form: e.form, off: e.off });
  it.state = o.agents ? 'agents' : it.impl ? 'implementation' : it.enforced.length ? 'enforced' : it.coverage.length ? 'coverage' : it.form.length ? 'form' : 'instruction';
  const chips = it.enforced.concat(it.coverage, it.form, it.off);
  it.enforcement = it.state === 'instruction' ? 'instruction only' : it.state === 'agents' ? 'run by agents before a release' : it.state === 'implementation' && !chips.length ? (it.kind === 'code' ? 'code' : 'implementation')
    : (it.state === 'implementation' ? 'implementation · ' : '') + chips.map((x) => x.label).join(' · ');
  return it;
}

// ---- the tabs ----
function workflowTab(cx) {
  const R = cx.root; const items = []; const readme = rd(path.join(R, 'workflow', 'README.md')) || '';
  const sk = (name, install, strict) => {
    const f = path.join(R, 'workflow', 'skills', name, 'SKILL.md'); const m = front(rd(f)); const full = (m.name || '').length + (m.description || '').length;
    items.push(makeItem(cx, 'workflow', { kind: 'skill', name, desc: describe(m.description, strict, 'workflow/' + name, cx.problems, m.lines.description), tag: m.applies || 'any task', install, size: install === 'default' ? full : null, path: 'workflow/skills/' + name, group: 'skills' }));
  };
  sk('flow', 'default', false); sk('flow-chat', 'opt-in', false);
  const where = Object.fromEntries(tableAfter(readme, /^\| Where \| What \|/).map((r) => [r[0].replace(/`/g, ''), r[1]]));
  for (const [key, rel, name] of [['hooks/', 'workflow/hooks', 'hooks'], ['INSTALL.md', 'workflow/INSTALL.md', 'INSTALL.md']]) {
    items.push(makeItem(cx, 'workflow', { kind: 'engine', name, desc: describe(where[key], true, 'workflow/' + name, cx.problems), tag: 'any task', install: name === 'hooks' ? 'default' : 'kit only', path: rel, group: 'engine' }));
  }
  const phases = tableAfter(readme, /^\| Task type \| Phases \|/).map((r) => [r[0].replace(/`/g, ''), r[1].split('→').map((x) => x.trim()).join(' → ')]);
  if (phases.length < 4) cx.problems.push('workflow/README.md: the phase table (Task type | Phases) has ' + phases.length + ' rows, expected feature, bug, refactor and research');
  const mer = rd(path.join(R, 'README.md')) || ''; const stops = Array.from(mer.matchAll(/\["(\d) · ([^<"]+)<br\/>([^"]+)"\]:::you/g), (m) => ({ n: Number(m[1]), title: m[2].trim(), does: m[3].trim() }));
  if (stops.length !== 3) cx.problems.push('README.md: expected the three user stops in the flow diagram, found ' + stops.length);
  return { items, extras: [{ title: 'Phases per task type', head: ['task type', 'phases'], rows: phases }, { title: 'The three stops for the user', head: ['stop', 'you'], rows: stops.map((s) => [s.n + ' · ' + s.title, s.does]) }], stops };
}
function teamTab(cx) {
  const R = cx.root; const T = require(path.join(R, 'team', 'lib.js')); const roles = T.listRoles(path.join(R, 'team', 'roles'));
  const items = roles.map((r) => {
    const classes = [r.writes.length ? 'writes ' + r.writes.join(', ') : '', r.reviews.length ? 'reviews ' + r.reviews.join(', ') : ''].filter(Boolean).join('; ');
    return makeItem(cx, 'team', { kind: 'agent', name: r.name, desc: describe(r.description, true, 'team/' + r.name, cx.problems, front(r.text).lines.description), tag: r.applies, facet: r.model ? T.label({ model: r.model, effort: r.effort }) : 'from the task', install: 'default',
      size: r.name.length + r.description.length, path: 'team/roles/' + r.name + '.md', detail: [['classes', classes || 'none'], ['tools', r.tools.join(', ')]] });
  });
  const table = JSON.parse(rd(path.join(R, 'team', 'models.json')));
  const kinds = (tier) => Object.keys(table.kinds).filter((k) => table.kinds[k] === tier).join(', ') || '–';
  const classRows = T.CLASSES.map((c) => [c, roles.filter((r) => r.writes.includes(c)).map((r) => r.name).join(', ') || '–', roles.filter((r) => r.reviews.includes(c)).map((r) => r.name).join(', ') || '–']);
  return { items, extras: [{ title: 'Who writes and who reviews each class (a role never reviews what it writes)', head: ['class', 'written by', 'reviewed by'], rows: classRows },
    { title: 'The one model table', head: ['tier', 'model · effort', 'when', 'kinds'], rows: Object.entries(table.tiers).map(([k, v]) => [k + (k === table.default ? ' (default)' : ''), v.model + ' · ' + v.effort, v.when, kinds(k)]) }] };
}
function guidesTab(cx) {
  const R = cx.root; const G = require(path.join(R, 'guides', 'lib.js')); const E = cx.E; const items = [];
  for (const g of G.listGuides(path.join(R, 'guides'))) {
    const text = rd(g.file) || ''; const m = front(text); const mine = new Set(E.idItems(text).map((x) => x.id));
    const covering = cx.cases.review.filter((c) => c.caught_by.some((i) => mine.has(i))).map((c) => label.coverage(c.id));
    items.push(makeItem(cx, 'guides', { kind: 'guide', name: g.name, desc: describe(m.description, true, 'guides/' + g.name, cx.problems, m.lines.description), tag: m.applies, install: 'default', coverage: covering,
      size: (m.name || '').length + (m.description || '').length, path: 'guides/' + g.name, group: m.applies, detail: [['checklist ids', Array.from(mine).join(', ') || 'none']] }));
  }
  items.sort((a, b) => TAGS.indexOf(a.tag) - TAGS.indexOf(b.tag) || (a.name < b.name ? -1 : 1));
  return { items, extras: [] };
}
function guardsTab(cx) {
  const items = []; const L = cx.L;
  for (const r of cx.rules) {
    const sw = L.switchable(r); const ev = [].concat(r.event).join(', ');
    const how = !sw ? 'cannot be switched off' : r.defaultOn ? '"' + r.id + '": false switches it off' : '"' + r.id + '": true switches it on';
    items.push(makeItem(cx, 'guards', { kind: 'rule', name: r.id, desc: describe(r.what, true, 'guards/' + r.id, cx.problems), tag: r.applies, facet: ev + (sw ? '' : ' · fixed'), install: r.defaultOn ? 'default' : 'opt-in',
      impl: true, ruleOn: r.defaultOn, path: 'guards/rules/' + r.id + '.js', detail: [['switch', how]].concat(r.covers && r.covers.length ? [['covers', r.covers.join(', ')]] : []) }));
  }
  const layers = JSON.parse(rd(path.join(cx.root, 'guards', 'layers.json')) || '{"layers":[]}').layers;
  if (layers.length !== 4) cx.problems.push('guards/layers.json: expected four layers (blocked before, caught after, visible afterwards, not caught), found ' + layers.length);
  return { items, extras: [{ title: 'What is caught, and when', head: ['layer', 'what'], rows: layers.map((l) => [l.label + (l.how ? ' (' + l.how + ')' : ''), plain(l.what)]), wide: true, collapsed: true, summary: layers.map((l) => l.label).join(' · ') }] };
}
function factoryTab(cx) {
  const R = cx.root; const items = []; const readme = rd(path.join(R, 'factory', 'README.md')) || '';
  const sk = (rel, name) => {
    const m = front(rd(path.join(R, rel, 'SKILL.md'))); const own = name === 'weekly-check';
    items.push(makeItem(cx, 'factory', { kind: 'skill', name, desc: describe(m.description, true, 'factory/' + name, cx.problems, m.lines.description), tag: m.applies, install: own ? 'default' : 'opt-in',
      size: (m.name || '').length + (m.description || '').length, path: rel, group: 'skills' }));
  };
  sk('factory', 'factory'); sk('factory/weekly-check', 'weekly-check');
  const contents = tableAfter((/<!-- contents -->\n([\s\S]*?)<!-- \/contents -->/.exec(nl(readme)) || [, ''])[1], /^\| file \| what \| idea from \|/);
  if (!contents.length) cx.problems.push('factory/README.md: the contents table is missing');
  const installed = new Set(require(path.join(R, 'scripts', 'install', 'copy.js')).kitFiles().map((k) => fwd(path.relative(R, k.src))));
  for (const [file, what] of contents.map((r) => [r[0].replace(/`/g, ''), r[1]])) {
    if (/(^|\/)SKILL\.md$/.test(file)) continue;
    const rel = 'factory/' + file; const js = /\.js$/.test(file);
    items.push(makeItem(cx, 'factory', { kind: js ? 'code' : 'file', impl: js, name: file, desc: describe(what, true, 'factory/' + file, cx.problems), tag: 'any task', install: installed.has(rel) ? 'opt-in' : 'kit only', path: rel, group: js ? 'code' : 'files' }));
  }
  const tiers = JSON.parse(rd(path.join(R, 'factory', 'templates', 'risk-tiers.json')) || '{"tiers":[]}').tiers;
  const cards = require(path.join(R, 'factory', 'cards.js'));
  const gates = tableAfter(readme, /^\| Gate \| Is the flow's \| Shows \| The card becomes \|/).map((r) => [plain(r[0]), plain(r[2]), plain(r[3])]);
  return { items, extras: [{ title: 'Card life cycle', head: ['gate', 'shows', 'the card becomes'], rows: gates.concat([['statuses', cards.STATUSES.filter((s) => s !== 'dropped').join(' → ') + ' (or dropped)', '']]) },
    { title: 'Risk tiers and their review lenses (each lens is its own record, its own fresh agent)', head: ['tier', 'takes', 'lenses'], rows: tiers.map((t) => [t.name, t.means, t.lenses.join(', ')]) }] };
}
function evalsTab(cx) {
  const R = cx.root; const items = []; const E = cx.E; const base = (() => { try { return JSON.parse(rd(path.join(R, 'evals', 'baseline.json'))); } catch (e) { return null; } })(); const st = (id) => (base && base.cases && base.cases[id]) || 'not in the baseline';
  const sm = front(rd(path.join(R, 'evals', 'SKILL.md')));
  items.push(makeItem(cx, 'evals', { kind: 'skill', name: 'evals', desc: describe(sm.description, true, 'evals/evals', cx.problems, sm.lines.description), tag: sm.applies, install: 'default', size: (sm.name || '').length + (sm.description || '').length, path: 'evals/SKILL.md', group: 'skill' }));
  for (const c of cx.cases.mechanics) items.push(makeItem(cx, 'evals', { kind: 'case', name: c.id, desc: describe(c.promise, true, 'evals/' + c.id, cx.problems), tag: 'any task', facet: 'L1 mechanics · ' + st(c.id), install: 'kit only', impl: true, path: c.file, group: 'Level 1: mechanics (a really installed kit)', detail: [['steps', String((c.steps || []).length)]] }));
  for (const c of cx.cases.review) items.push(makeItem(cx, 'evals', { kind: 'case', name: c.id, desc: describe(c.title, true, 'evals/' + c.id, cx.problems), tag: ['code', 'tests', 'page'].includes(c.class) ? 'code only' : 'any task', facet: 'L1 ' + c.class + ' · ' + st(c.id), install: 'kit only', impl: true, path: c.file, group: 'Level 1: coverage (is the reviewer told to look)', detail: [['checklist ids', c.caught_by.join(', ')]] }));
  for (const c of cx.cases.full) items.push(makeItem(cx, 'evals', { kind: 'case', name: c.id, desc: describe(c.title, true, 'evals/' + c.id, cx.problems), tag: ['code', 'tests', 'page', 'build'].includes(c.class) ? 'code only' : 'any task', facet: 'L2 ' + c.class + ' · ' + (c.mechanical ? 'scored by the kit' : 'blind run'), install: 'kit only',
    impl: !!c.mechanical, agents: !c.mechanical, path: c.file, group: 'Level 2: blind full runs (before a release)', detail: [['rubric', String((c.rubric || []).length) + ' checks']] }));
  const un = nl(rd(path.join(R, 'evals', 'UNCOVERED.md')) || ''); const worth = (un.split(/^## /m).find((s) => /^No case yet/.test(s)) || '');
  const unc = Array.from(worth.matchAll(/^- `([a-z0-9-]+)` — (.+)$/gm), (m) => [m[1], m[2]]);
  const by = base && base.coverage ? Object.entries(base.coverage.byClass).map(([k, v]) => [k, v.covered + ' / ' + v.total]) : [];
  const extras = [{ title: 'Baseline' + (base ? ' (' + base.sha.slice(0, 7) + ', ' + base.date + ')' : ''), head: ['measure', 'covered or passing'], rows: base ? [['mechanics', base.mechanics.pass + ' / ' + base.mechanics.total], ['coverage, all classes', base.coverage.covered + ' / ' + base.coverage.total]].concat(by.map(([k, v]) => ['coverage, ' + k, v])) : [] }];
  extras.push({ title: 'Checklist ids with no case yet that are worth one', head: ['id', 'why none yet'], rows: unc });
  return { items, extras };
}
function vendorTab(cx) {
  const R = cx.root; const V = require(path.join(R, 'scripts', 'vendor.js')); const src = V.loadSources(R); const items = []; if (src.error) cx.problems.push(src.error);
  const owners = {};
  for (const s of src.skills) {
    const vend = s.status === 'vendored'; const f = vend ? path.join(R, 'vendor', s.owner, s.name, 'SKILL.md') : null; const m = vend ? front(rd(f)) : {};
    const raw = vend ? m.description : s.reason; const install = !vend ? 'link-only' : s.flow ? 'default' : 'opt-in';
    items.push(makeItem(cx, 'vendor', { kind: vend ? 'vendored' : 'link', name: s.name, desc: describe(raw, false, 'vendor/' + s.name, cx.problems), tag: m.applies && TAGS.includes(m.applies) ? m.applies : 'any task', facet: s.license, install,
      path: vend ? 'vendor/' + s.owner + '/' + s.name : 'vendor/LINKS.md', group: vend ? 'Vendored: copied unedited, with the license' : 'Link only: not copied', detail: [['upstream', s.upstream.replace(/^https:\/\//, '')], ['owner', s.owner || '–']].concat(vend ? [] : [['why not copied', s.reason]]) }));
    const o = s.owner || 'link only'; owners[o] = owners[o] || { n: 0, lic: new Set() }; owners[o].n++; owners[o].lic.add(s.license);
  }
  items.sort((a, b) => (a.group < b.group ? 1 : a.group > b.group ? -1 : a.name < b.name ? -1 : 1));
  return { items, extras: [{ title: 'Per upstream author', head: ['author', 'skills', 'license'], rows: Object.entries(owners).map(([o, v]) => [o, String(v.n), Array.from(v.lic).join(', ')]) }] };
}
function decisionsTab(cx) {
  const R = cx.root; const D = require(path.join(R, 'workflow', 'hooks', 'flow-decisions.js')); const dir = path.join(R, 'docs', 'decisions'); const items = [];
  for (const r of D.list(dir)) {
    items.push(makeItem(cx, 'decisions', { kind: 'decision', name: r.id, desc: describe(r.title, true, 'decisions/' + r.id, cx.problems), tag: 'any task', facet: r.date, install: 'kit only', path: 'docs/decisions/' + r.file }));
  }
  return { items, extras: [] };
}
function repoTab(cx) {
  const R = cx.root; const items = []; const CODE_FOLDERS = ['scripts', 'test']; // folders of code: implementation
  const folder = (name) => items.push(makeItem(cx, 'repo', { kind: 'folder', name: name + '/', desc: describe(OTHER[name], true, 'repo/' + name, cx.problems), tag: 'any task', install: name === 'chat-pack' ? 'opt-in' : 'kit only',
    impl: CODE_FOLDERS.includes(name), path: name, group: 'folders' }));
  for (const n of Object.keys(OTHER)) folder(n);
  const script = (rel, installed) => items.push(makeItem(cx, 'repo', { kind: 'code', impl: true, name: rel, desc: describe(headerSentence(rd(path.join(R, rel))), true, 'repo/' + rel, cx.problems), tag: 'any task', install: installed || 'kit only', path: rel, group: 'scripts' }));
  for (const f of files(path.join(R, 'scripts'), /\.js$/)) script('scripts/' + f);
  script('install.js', 'default'); script('run-tests.js');
  return { items, extras: [] };
}

const BUILDERS = { workflow: workflowTab, team: teamTab, guides: guidesTab, guards: guardsTab, factory: factoryTab, evals: evalsTab, vendor: vendorTab, decisions: decisionsTab, repo: repoTab };

// ---- folders: every one claimed by exactly one tab, and every part's folder holds an item ----
/** Every folder of the repo (relative, "/"). In a git repo (root is its top level): the folders of the tracked and staged files, so a local
 *  untracked folder (.vscode, a scratch dir) cannot break the build. Outside git: the filesystem, without .git, node_modules, .flow, dot folders
 *  the kit does not own (.claude is its own), whatever .gitignore names, a project's own files and ignored output. */
function gitFolders(root) {
  // git itself says whether root is the top level (empty "cdup"): comparing paths fails on Windows, where the temp folder may be
  // spelled with an 8.3 short name and git prints the long form with forward slashes.
  let up; try { up = cp.execFileSync('git', ['rev-parse', '--show-cdup'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch (e) { return null; }
  if (up !== '') return null;
  let out; try { out = cp.execFileSync('git', ['ls-files', '-z', '--cached'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { return null; }
  const set = new Set();
  for (const f of out.split('\0').filter(Boolean)) { const parts = f.split('/'); parts.pop(); for (let i = 1; i <= parts.length; i++) set.add(parts.slice(0, i).join('/')); }
  return Array.from(set).filter((r) => !ownedElsewhere(r)).sort();
}
const ownedElsewhere = (r) => r.split('/').some((n) => SKIP_DIRS.has(n)) || IGNORED.includes(r) || /^projects\/[^/]+/.test(r);
/** .gitignore lines as tests on a folder path (a name, a "dir/", a path or a * glob; "!" lines are left out). */
function ignoreTests(root) {
  const lines = (rd(path.join(root, '.gitignore')) || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && !l.startsWith('!'));
  return lines.map((l) => { const dir = l.replace(/\/$/, ''); const anchored = dir.includes('/'); const re = new RegExp('^' + dir.replace(/^\//, '').replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*') + '$');
    return (r) => (anchored ? re.test(r) : r.split('/').some((n) => re.test(n))); });
}
function walkDirs(root) {
  const g = gitFolders(root); if (g) return g;
  const out = []; const ign = ignoreTests(root);
  (function walk(rel) {
    for (const n of dirs(path.join(root, rel))) {
      const r = rel ? rel + '/' + n : n; if (SKIP_DIRS.has(n) || IGNORED.includes(r) || /^projects\/[^/]+/.test(r) || (n.startsWith('.') && n !== '.claude' && n !== '.github') || ign.some((f) => f(r))) continue;
      out.push(r); walk(r);
    }
  })('');
  return out;
}
/** { folder: [tab ids that claim it] } for each folder, by the claims table. */
function findClaims(folders, claims) {
  const out = {};
  for (const d of folders) out[d] = Object.keys(claims).filter((t) => claims[t].some((c) => c.p === d || (c.tree && d.startsWith(c.p + '/'))));
  return out;
}
function folderProblems(root, items, claims) {
  const P = []; const folders = walkDirs(root); const cl = findClaims(folders, claims || CLAIMS);
  for (const d of folders) {
    if (cl[d].length === 0) P.push('folder ' + d + '/ is claimed by no tab: add it to a part or to the "repo" tab (scripts/guide.js CLAIMS and OTHER)');
    else if (cl[d].length > 1) P.push('folder ' + d + '/ is claimed by more than one tab (' + cl[d].join(', ') + '): one folder, one tab');
  }
  for (const n of Object.keys(OTHER)) if (!exists(path.join(root, n))) P.push('scripts/guide.js OTHER names the folder ' + n + '/, which does not exist');
  const parts = TAB_IDS.filter((t) => t !== 'repo');
  for (const d of folders) {
    const tab = cl[d].length === 1 ? cl[d][0] : null; if (!tab || !parts.includes(tab) || d === tab || (tab === 'decisions' && d === 'docs/decisions')) continue;
    const mine = items.filter((i) => i.tab === tab).map((i) => i.path);
    if (!mine.some((p) => p === d || p.startsWith(d + '/') || d.startsWith(p + '/'))) P.push('folder ' + d + '/ is under the ' + tab + ' tab but holds no item shown there');
  }
  return P;
}

// ---- the build ----
function build(root, opts) {
  root = path.resolve(root || KIT); opts = opts || {}; const problems = [];
  const cx = context(root, opts, problems); const tabs = []; let stops = [];
  for (const id of TAB_IDS) {
    let r; try { r = BUILDERS[id](cx); } catch (e) { problems.push(id + ' tab: ' + e.message); r = { items: [], extras: [] }; }
    if (r.stops) stops = r.stops;
    tabs.push({ id, title: TITLES[id], question: QUESTION[id], facetLabel: FACET[id], items: r.items, extras: r.extras || [], claims: CLAIMS[id].map((c) => c.p + (c.tree ? '/' : '')) });
  }
  const items = [].concat(...tabs.map((t) => t.items));
  const seen = new Set(); for (const i of items) { if (seen.has(i.id)) problems.push('two items share the id ' + i.id); seen.add(i.id); if (!i.tag || !i.enforcement) problems.push(i.id + ': an item needs a tag and an enforcement cell'); }
  for (const k of Object.keys(cx.declared)) if (!cx.used.has(k)) problems.push('scripts/guide-enforcement.json names "' + k + '", which is not an item of the page');
  problems.push(...folderProblems(root, items, null));
  const readme = rd(path.join(root, 'README.md')) || ''; const para = (/^# .*\n\n([^\n]+)/.exec(nl(readme)) || [])[1] || ''; const sentence = (/^(.+?[.!?])(\s|$)/.exec(para) || [])[1] || para;
  if (!sentence) problems.push('README.md: no first paragraph to take the one-line description from');
  const count = (s) => items.filter((i) => i.state === s).length;
  const ofKind = (...k) => items.filter((i) => k.includes(i.kind)); const loaded = items.filter((i) => i.size != null);
  const skillChars = loaded.filter((i) => i.kind !== 'agent').reduce((n, i) => n + i.size, 0); const agentChars = loaded.filter((i) => i.kind === 'agent').reduce((n, i) => n + i.size, 0);
  const hooks = opts.hooks === false ? 0 : require(path.join(root, 'guards', 'context.js')).hookText(root).none;
  const cfg = JSON.parse(rd(path.join(root, 'agentio.config.json')) || rd(path.join(root, 'agentio.config.example.json')) || '{}'); const budget = (cfg.contextBudget || {}).alwaysLoadedTotalChars || null;
    const data = {
    kit: { name: (/^# (.+)$/m.exec(nl(readme)) || [, 'kit'])[1], sentence, stops,
      totals: { skills: ofKind('skill', 'guide').length, vendored: ofKind('vendored').length, linkOnly: ofKind('link').length, agents: ofKind('agent').length, rules: ofKind('rule').length, evalCases: ofKind('case').length, decisions: ofKind('decision').length, items: items.length,
        enforced: count('enforced'), coverage: count('coverage'), form: count('form'), instruction: count('instruction'), implementation: count('implementation'), runByAgents: count('agents'),
        notEnforced: count('coverage') + count('form') + count('instruction'), alwaysLoaded: { chars: skillChars + agentChars + hooks, budget, skills: skillChars, agents: agentChars, hooks } } },
    tabs,
  };
  if (problems.length) { const e = new Error('The guide page cannot be built:\n- ' + problems.join('\n- ')); e.problems = problems; throw e; }
  return data;
}

const OUT = (root) => ({ html: path.join(root, 'docs', 'guide.html'), oldJson: path.join(root, 'docs', 'guide.json') });
const jsonText = (d) => JSON.stringify(d) + '\n';
function outputs(root, opts) { const d = build(root, opts); return { data: d, json: jsonText(d), html: require('./guide-html.js').render(d) }; }
function check(root, opts) {
  root = path.resolve(root || KIT); const out = outputs(root, opts); const f = OUT(root); const bad = [];
  if (rd(f.html) === null || nl(rd(f.html)) !== out.html) bad.push('docs/guide.html is ' + (rd(f.html) === null ? 'missing' : 'out of date') + ': run node scripts/guide.js');
  if (exists(f.oldJson)) bad.push('docs/guide.json is no longer written (node scripts/guide.js --json prints it): delete it');
  let current = true; try { current = require(path.join(root, 'guards', 'context.js')).readmeCurrent(); } catch (e) { current = false; }
  if (!current) bad.push('guards/README.md: the generated rules or layers block is out of date: run node guards/context.js --rules --write');
  return bad;
}
function write(root, opts) { root = path.resolve(root || KIT); const out = outputs(root, opts); const f = OUT(root); fs.mkdirSync(path.dirname(f.html), { recursive: true }); fs.writeFileSync(f.html, out.html); return out.data; }
module.exports = { KIT, TAB_IDS, CLAIMS, OTHER, MAX_DESC, front, describe, headerSentence, walkDirs, findClaims, folderProblems, build, outputs, check, write };

if (require.main === module) {
  const a = process.argv.slice(2);
  try {
    if (a.includes('--check')) { const bad = check(KIT); if (bad.length) { console.error(bad.join('\n')); process.exit(1); } console.log('Guide OK: docs/guide.html is current and so is the generated block of guards/README.md.'); }
    else if (a.includes('--json')) process.stdout.write(jsonText(build(KIT)));
    else { const d = write(KIT); const T = d.kit.totals; console.log('docs/guide.html written (' + T.items + ' items: ' + T.enforced + ' enforced, ' + T.notEnforced + ' not enforced (' + T.instruction + ' instruction only, ' + T.coverage + ' coverage only, ' + T.form + ' form only), ' + T.implementation + ' implementation, ' + T.runByAgents + ' run by agents).'); }
  } catch (e) { console.error(e.message); process.exit(1); }
}
