'use strict';
// The guide page (scripts/guide.js, docs/guide.html, docs/guide.json): built from the repo, so it cannot go stale. Fixtures are
// copies of the repo in a temp folder, changed one way at a time.
const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path'); const cp = require('child_process');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'guidehome-')); process.env.HOME = HOME; process.env.USERPROFILE = HOME; // measure() reads the user's own ~/.claude
const ROOT = path.resolve(__dirname, '..');
const G = require(path.join(ROOT, 'scripts', 'guide.js'));
const H = require(path.join(ROOT, 'scripts', 'guide-html.js'));
const rd = (f) => fs.readFileSync(f, 'utf8');
const SKIP = new Set(['.git', 'node_modules', '.flow', 'test', '.claude', 'projects', 'results']);

/** A copy of the repo's sources (no tests, no install, no history): enough for the page to build. */
function fixture() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'guidefix-'));
  (function copy(from, to) {
    fs.mkdirSync(to, { recursive: true });
    for (const e of fs.readdirSync(from, { withFileTypes: true })) {
      if (SKIP.has(e.name)) continue;
      if (e.isDirectory()) copy(path.join(from, e.name), path.join(to, e.name)); else fs.copyFileSync(path.join(from, e.name), path.join(to, e.name));
    }
  })(ROOT, d);
  for (const n of ['test', '.claude', 'projects', 'chat-pack']) fs.mkdirSync(path.join(d, n), { recursive: true });
  return d;
}
const build = (d) => G.build(d, { hooks: false });
const tryBuild = (d) => { try { build(d); return null; } catch (e) { return e.message; } };
const guide = (d, name, front, body) => { fs.mkdirSync(path.join(d, 'guides', name), { recursive: true }); fs.writeFileSync(path.join(d, 'guides', name, 'SKILL.md'), '---\n' + front + '\n---\n\n' + (body || '# ' + name + '\n')); };
const data = G.build(ROOT);
const html = rd(path.join(ROOT, 'docs', 'guide.html'));

test('The page has the nine tabs in order and every part of the kit on them', () => {
  assert.deepEqual(data.tabs.map((t) => t.id), ['workflow', 'team', 'guides', 'guards', 'factory', 'evals', 'vendor', 'decisions', 'repo']);
  const T = data.kit.totals; const n = (id) => data.tabs.find((t) => t.id === id).items.length;
  assert.equal(n('team'), 6); assert.equal(T.agents, 6); assert.equal(n('guards'), T.rules); assert.equal(T.rules, require(path.join(ROOT, 'guards', 'launch.js')).listRules().length);
  assert.equal(n('guides'), require(path.join(ROOT, 'guides', 'lib.js')).listGuides().length); assert.equal(n('decisions'), require(path.join(ROOT, 'scripts', 'decisions.js')).list(path.join(ROOT, 'docs', 'decisions')).length);
  assert.equal(T.evalCases, 41); assert.equal(T.items, data.tabs.reduce((s, t) => s + t.items.length, 0));
  assert.equal(data.kit.stops.length, 3); assert.match(data.kit.sentence, /^A kit for working with coding agents/);
});
test('Header: the three stops, the totals and the always-loaded characters against the budget', () => {
  const al = data.kit.totals.alwaysLoaded; assert.ok(al.chars > 0 && al.budget > al.chars, JSON.stringify(al));
  assert.equal(al.chars, al.skills + al.agents + al.hooks);
  for (const s of data.kit.stops) assert.ok(html.includes(H.esc(s.title)));
  assert.match(html, new RegExp('<b>' + data.kit.totals.skills + '</b> skills')); assert.match(html, /always loaded: <b>[\d,]+<\/b> of [\d,]+ characters/);
});
test('The always-loaded characters are what a real install measures (skills and agents)', () => {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'guideinst-'));
  const r = cp.spawnSync(process.execPath, [path.join(ROOT, 'install.js'), t], { encoding: 'utf8', env: Object.assign({}, process.env, { HOME, USERPROFILE: HOME }) }); assert.equal(r.status, 0, r.stderr);
  const m = require(path.join(ROOT, 'guards', 'context.js')).measure(t);
  assert.equal(m.totals.skills, data.kit.totals.alwaysLoaded.skills); assert.equal(m.totals.agents, data.kit.totals.alwaysLoaded.agents);
});

test('A skill with no one-line description fails the build', () => {
  const d = fixture(); assert.equal(tryBuild(d), null, 'the copy builds');
  guide(d, 'no-description', 'name: no-description\napplies: any task');
  assert.match(tryBuild(d), /guides\/no-description: no one-line description/);
  const e = fixture(); guide(e, 'too-long', 'name: too-long\napplies: any task\ndescription: ' + 'x'.repeat(201));
  assert.match(tryBuild(e), /guides\/too-long: the description is 201 characters, the limit is 200/);
  const p = []; G.describe('one\ntwo', true, 'a/b', p); assert.match(p[0], /a\/b: the description has a line break/);
  const q = []; G.describe('', false, 'a/c', q); assert.match(q[0], /a\/c: no one-line description/);
});
test('Third-party and long skill text is summarised to its first sentence, never cut mid-word, and a folded YAML description is read', () => {
  const long = 'First sentence here. ' + 'word '.repeat(80); const p = [];
  const d = G.describe(long, false, 'x', p); assert.equal(d.text, 'First sentence here.'); assert.equal(p.length, 0);
  const cut = G.describe('abcde ' + 'abcdefghi '.repeat(40), false, 'x', p).text; assert.ok(cut.length <= 200 && cut.endsWith('…') && !/\s…$/.test(cut), cut);
  assert.equal(G.front('---\nname: n\ndescription: >-\n  one\n  two\napplies: x\n---\n').description, 'one two'); assert.equal(G.front('---\nname: n\ndescription: "quoted"\n---\n').description, 'quoted');
});

test('Every folder in the repo appears under exactly one tab', () => {
  const folders = G.walkDirs(ROOT); const cl = G.findClaims(folders, G.CLAIMS);
  assert.ok(folders.length > 100);
  for (const f of folders) assert.equal(cl[f].length, 1, f + ' is claimed by [' + cl[f].join(', ') + ']');
  for (const top of fs.readdirSync(ROOT, { withFileTypes: true }).filter((e) => e.isDirectory() && !['.git', 'node_modules', '.flow'].includes(e.name))) assert.equal(cl[top.name].length, 1, top.name);
  assert.deepEqual(G.folderProblems(ROOT, [].concat(...data.tabs.map((t) => t.items))), []);
});
test('A folder no tab claims, one a part does not show, and one two tabs claim each fail', () => {
  const d = fixture(); fs.mkdirSync(path.join(d, 'newthing')); assert.match(tryBuild(d), /folder newthing\/ is claimed by no tab/);
  const e = fixture(); fs.mkdirSync(path.join(e, 'team', 'extra')); assert.match(tryBuild(e), /folder team\/extra\/ is under the team tab but holds no item shown there/);
  const f = fixture(); fs.mkdirSync(path.join(f, 'guides', 'empty')); assert.match(tryBuild(f), /folder guides\/empty\/ is under the guides tab but holds no item/);
  const two = G.findClaims(['a/b'], { x: [{ p: 'a', tree: true }], y: [{ p: 'a/b' }] }); assert.deepEqual(two['a/b'], ['x', 'y']);
  const sample = G.folderProblems(ROOT, [], { x: [{ p: 'scripts', tree: true }], y: [{ p: 'scripts' }] }).filter((p) => /scripts\/ is claimed by more than one tab \(x, y\)/.test(p)); assert.equal(sample.length, 1);
});

test('The page works with the network off: no URL, no external file, all data inline', () => {
  assert.ok(!/https?:\/\//i.test(html), 'a URL in the page');
  assert.ok(!/<link\b/i.test(html) && !/<script[^>]*\bsrc=/i.test(html) && !/<img\b|<iframe|<object|<embed|@import|url\(/i.test(html));
  assert.ok(!/\b(src|href|action|poster|data)=["'](?!#|\.\.\/|decisions\/|\.\/)/.test(html.replace(/<script>[\s\S]*<\/script>/, '')), 'an attribute that points off the page');
  assert.ok(!/\bfetch\(|XMLHttpRequest|import\(|WebSocket|navigator\.sendBeacon/.test(html), 'the script reaches for the network');
  assert.equal((html.match(/<script/g) || []).length, 1); assert.equal((html.match(/<style/g) || []).length, 1);
  for (const it of [].concat(...data.tabs.map((t) => t.items)).slice(0, 5)) assert.ok(html.includes(H.esc(it.name)), it.name + ' is in the page itself');
});
test('The page wears the kit\'s look: its colour tokens are the plan page\'s, light and dark, and it adapts to a phone', () => {
  const tk = H.tokens(); assert.ok(html.includes(tk.light) && html.includes(tk.dark));
  assert.match(html, /prefers-color-scheme:dark/); assert.match(html, /data-theme="dark"/); assert.match(html, /@media \(max-width:760px\)/); assert.match(html, /name="viewport"/);
  assert.match(rd(path.join(ROOT, 'workflow', 'skills', 'flow', 'plan-template.html')), /--acc:#2f5a5c/);
});

test('Each item shows its tag and what enforces it: no row has an empty tag or an empty enforcement cell', () => {
  const items = [].concat(...data.tabs.map((t) => t.items));
  for (const it of items) { assert.ok(['any task', 'code only'].includes(it.tag), it.id + ' tag'); assert.ok(it.enforcement.trim().length > 0, it.id + ' enforcement'); assert.equal(it.state === 'instruction', it.enforcement === 'instruction only', it.id); assert.ok(['enforced', 'coverage', 'form', 'instruction', 'implementation', 'agents'].includes(it.state), it.id); }
  const rows = html.split(' data-row ').slice(1);
  for (const r of rows) { assert.match(r, /<span class="tg"><i class="mb[^"]*">(any task|code only)<\/i><\/span>/); assert.match(r, /<span class="en"><span class="(mb|imp)[ "]/, 'enforcement cell'); }
});
test('The row count of the page equals the item count of the data, per tab', () => {
  assert.equal((html.match(/ data-row /g) || []).length, data.kit.totals.items);
  for (const t of data.tabs) { const s = html.split('id="p-' + t.id + '"')[1].split('</section>')[0]; assert.equal((s.match(/ data-row /g) || []).length, t.items.length, t.id); }
});

test('Enforcement is derived from the owners: a role by the independence guard, a rule by the cases that test it, a guide by the coverage cases that name its checklist ids', () => {
  const by = (tab, name) => data.tabs.find((t) => t.id === tab).items.find((i) => i.name === name);
  for (const r of data.tabs[1].items) assert.ok(r.enforced.some((e) => e.type === 'rule' && e.id === 'independence'), r.name);
  assert.equal(by('team', 'builder').facet, 'from the task'); assert.match(by('team', 'codebase-owner').facet, /^\w+ · \w+$/);
  const sec = by('guards', 'secrets'); assert.ok(sec.enforced.some((e) => e.type === 'case' && e.id === 'secret-write-blocked') && !sec.enforced.some((e) => e.id === 'secrets'), 'a rule is not its own evidence');
  assert.ok(by('guides', 'architecture').coverage.some((e) => e.type === 'coverage' && e.id === 'code-migration-no-rollback'));
  assert.ok(by('guides', 'git').enforced.some((e) => e.id === 'force-push')); assert.ok(by('guides', 'git').form.some((c) => c.id === 'guides/lib.js'));
  assert.equal(by('workflow', 'flow-chat').enforcement, 'instruction only'); assert.equal(by('guides', 'react').state, 'form'); assert.equal(by('guides', 'react').enforced.length, 0);
  assert.equal(by('guards', 'no-poll').install, 'opt-in'); assert.equal(by('guards', 'flow-guard').facet, 'PreToolUse · fixed');
});
test('A declared claim that names a rule, a case, a file or an item that does not exist fails the build; a true one shows', () => {
  const put = (d, enforced) => fs.writeFileSync(path.join(d, 'scripts', 'guide-enforcement.json'), JSON.stringify({ enforced }));
  const why = 'a reason that is long enough to say what has no owner';
  let d = fixture(); put(d, { 'guides/react': [{ ref: 'rule:no-such-rule', why }] }); assert.match(tryBuild(d), /guides\/react: enforced by rule "no-such-rule", which does not exist/);
  d = fixture(); put(d, { 'guides/react': [{ ref: 'case:no-such-case', why }] }); assert.match(tryBuild(d), /guides\/react: enforced by case "no-such-case", which is not a Level 1 mechanics case/);
  d = fixture(); put(d, { 'guides/react': [{ ref: 'code:nowhere/x.js', why }] }); assert.match(tryBuild(d), /code is implementation, not evidence/);
  d = fixture(); put(d, { 'guides/react': [{ ref: 'oops', why }] }); assert.match(tryBuild(d), /is not rule:<id>, case:<id>, check:<script> or seal:<file>/);
  d = fixture(); put(d, { 'guides/not-a-guide': [{ ref: 'rule:secrets', why }] }); assert.match(tryBuild(d), /names "guides\/not-a-guide", which is not an item of the page/);
  d = fixture(); put(d, { 'guides/react': [{ ref: 'check:guides/lib.js', why }] });
  const it = build(d).tabs[2].items.find((i) => i.name === 'react'); assert.equal(it.state, 'form'); assert.ok(it.form.some((c) => c.id === 'guides/lib.js'));
  d = fixture(); fs.rmSync(path.join(d, 'scripts', 'guide-enforcement.json')); assert.match(tryBuild(d), /guide-enforcement\.json is missing/);
});
test('An item nothing enforces says "instruction only" in the data and on the page, never a blank cell; a guide only a lint reads says "form"', () => {
  const it = item(data, 'workflow', 'flow-chat'); assert.deepEqual([it.enforcement, it.state, it.enforced.length + it.coverage.length + it.form.length], ['instruction only', 'instruction', 0]);
  assert.match(rowOf(html, 'flow-chat'), /<span class="en"><span class="mb am"[^>]*>instruction only<\/span>/); assert.match(html, /id="io"/);
  const d = fixture(); guide(d, 'lonely', 'name: lonely\ndescription: Use when nothing checks this guide.\napplies: code only');
  const out = G.outputs(d, { hooks: false }); const l = out.data.tabs[2].items.find((i) => i.name === 'lonely'); assert.equal(l.state, 'form'); assert.ok(l.form.length);
  assert.ok(out.data.kit.totals.notEnforced > out.data.kit.totals.instruction);
});
test('An item text with markup is escaped on the page and in the data', () => {
  const d = fixture(); guide(d, 'evil', 'name: evil\ndescription: Use <script>alert(1)</script> & "quotes" <b>bold</b>.\napplies: any task');
  const out = G.outputs(d, { hooks: false });
  assert.ok(out.html.includes('Use &lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quotes&quot; &lt;b&gt;bold&lt;/b&gt;.'));
  assert.ok(!out.html.includes('<script>alert(1)') && !out.html.includes('<b>bold</b>') && (out.html.match(/<script>/g) || []).length === 1);
  assert.ok(JSON.stringify(out.data).includes('<script>alert(1)</script>')); assert.equal(H.md('a `<i>` b'), 'a <code>&lt;i&gt;</code> b');
});

test('--check fails when a committed file is out of date, and passes on the written files', () => {
  const d = fixture(); const opts = { hooks: false }; fs.rmSync(path.join(d, 'docs', 'guide.html'), { force: true }); fs.rmSync(path.join(d, 'docs', 'guide.json'), { force: true }); assert.match(G.check(d, opts).join('\n'), /docs\/guide\.html is missing/);
  G.write(d, opts); assert.deepEqual(G.check(d, opts), []);
  fs.writeFileSync(path.join(d, 'docs', 'guide.html'), rd(path.join(d, 'docs', 'guide.html')).replace(/\n/g, '\r\n')); assert.deepEqual(G.check(d, opts), [], 'CRLF from a Windows checkout is not stale');
  const g = path.join(d, 'guides', 'react', 'SKILL.md'); fs.writeFileSync(g, rd(g).replace(/^description: /m, 'description: Changed. '));
  assert.deepEqual(G.check(d, opts).map((x) => x.replace(/ is .*/, '')), ['docs/guide.html']);
  G.write(d, opts); fs.writeFileSync(path.join(d, 'docs', 'guide.json'), '{}\n'); assert.match(G.check(d, opts).join('\n'), /docs\/guide\.json is no longer written/);
});
test('The committed docs/guide.html is what the repo builds now; the command-line check agrees', () => {
  assert.deepEqual(G.check(ROOT), []);
  const r = cp.spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'guide.js'), '--check'], { encoding: 'utf8', env: Object.assign({}, process.env, { HOME, USERPROFILE: HOME }) });
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /Guide OK/);
});
test('The check is part of node run-tests.js and of the README, with a link to the page', () => {
  assert.match(rd(path.join(ROOT, 'run-tests.js')), /scripts['"], ?['"]guide\.js['"]\), ?'--check'/);
  assert.match(rd(path.join(ROOT, 'README.md')), /\[docs\/guide\.html\]\(docs\/guide\.html\)/);
});

test('The layers table comes from guards/layers.json: README and page both render it', () => {
  const layers = JSON.parse(rd(path.join(ROOT, 'guards', 'layers.json'))).layers;
  assert.deepEqual(layers.map((l) => l.id), ['before', 'after', 'visible', 'not']);
  const C = require(path.join(ROOT, 'guards', 'context.js')); assert.ok(C.readmeCurrent()); assert.ok(rd(path.join(ROOT, 'guards', 'README.md')).includes(C.layersTable()));
  const ex = data.tabs[3].extras[0]; assert.equal(ex.rows.length, 4); assert.ok(ex.rows[0][0].startsWith('Blocked before'));
  const e = fixture(); fs.writeFileSync(path.join(e, 'guards', 'layers.json'), JSON.stringify({ layers: [] })); assert.match(tryBuild(e), /guards\/layers\.json: expected four layers/);
});
test('Decisions link to their files, evals show the baseline, the vendor tab splits vendored from link-only, the workflow tab has the phase table', () => {
  const dec = data.tabs[7].items; for (const i of dec) assert.ok(fs.existsSync(path.join(ROOT, i.path)), i.path); assert.ok(html.includes('href="../docs/decisions/0001-'));
  const ev = data.tabs[5]; assert.ok(ev.items.some((i) => /L1 mechanics · pass/.test(i.facet)) && ev.items.some((i) => /L1 code · covered/.test(i.facet)) && ev.items.some((i) => /^L2 /.test(i.facet)));
  assert.ok(ev.extras.some((x) => /Baseline/.test(x.title) && x.rows.length)); assert.ok(ev.extras.some((x) => /no case yet/.test(x.title) && x.rows.length >= 10));
  const v = data.tabs[6].items; assert.equal(v.filter((i) => i.install === 'link-only').length, data.kit.totals.linkOnly); assert.ok(v.filter((i) => i.install !== 'link-only').every((i) => /^[\w.-]+$/.test(i.facet)));
  assert.deepEqual(data.tabs[0].extras[0].rows.map((r) => r[0]), ['feature', 'bug', 'refactor', 'research']);
  assert.ok(data.tabs[1].extras.some((x) => /model table/.test(x.title) && x.rows.length === 11)); assert.ok(data.tabs[4].extras.some((x) => /Card life cycle/.test(x.title)));
});

// ---- the honest "what enforces it" column (review of the page) ----
const all = (d) => [].concat(...d.tabs.map((t) => t.items));
const item = (d, tab, name) => d.tabs.find((t) => t.id === tab).items.find((i) => i.name === name);
const rowOf = (h, name) => h.split(' data-row ').slice(1).find((r) => r.includes('<a href="../') && new RegExp('<span class="nm"><a [^>]*>' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '</a>').test(r));
const putMap = (d, enforced) => fs.writeFileSync(path.join(d, 'scripts', 'guide-enforcement.json'), JSON.stringify({ enforced }));
// git with no user or system config: an empty file, not os.devNull (\\.\nul on Windows, which git there does not take as a config file).
// A failed git call fails the test with git's own words: silently, the build would fall back to the filesystem walk and pass for git.
const NO_GIT_CONFIG = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gitcfg-')), 'empty'); fs.writeFileSync(NO_GIT_CONFIG, '');
const gitIn = (d, ...a) => {
  const r = cp.spawnSync('git', a, { cwd: d, encoding: 'utf8', env: Object.assign({}, process.env, { GIT_CONFIG_GLOBAL: NO_GIT_CONFIG, GIT_CONFIG_NOSYSTEM: '1' }) });
  assert.equal(r.status, 0, 'git ' + a.join(' ') + ' failed: ' + (r.error ? r.error.message : r.stderr));
  return r;
};

test('R1 three kinds of evidence, three looks: a coverage case is "coverage", never green; the legend defines each once', () => {
  for (const n of ['research', 'task-definition', 'architecture']) { const it = item(data, 'guides', n); assert.equal(it.state, 'coverage', n); assert.equal(it.enforced.length, 0, n); assert.ok(it.coverage.length, n); }
  const r = rowOf(html, 'architecture'); const en = /<span class="en">([\s\S]*?)<\/span><span class="in">/.exec(r)[1];
  assert.ok(/class="mb cv"/.test(en) && !/class="mb ok"/.test(en), en);
  const leg = /<ul class="legend">([\s\S]*?)<\/ul>/.exec(html)[1];
  for (const w of ['enforced', 'coverage', 'form checked', 'instruction only', 'implementation', 'run by agents', 'off by default']) assert.equal((leg.match(new RegExp('<li><span class="[^"]*">' + w + '</span>', 'g')) || []).length, 1, w);
  assert.equal((leg.match(/<li/g) || []).length, 7);
});
test('R1 the counts: not enforced = instruction only + coverage only + form only; one source for the toggle; implementation and run-by-agents are in neither', () => {
  const T = data.kit.totals; const c = (s) => all(data).filter((i) => i.state === s).length;
  for (const s of ['enforced', 'coverage', 'form', 'instruction', 'implementation']) assert.equal(T[s], c(s), s); assert.equal(T.runByAgents, c('agents'));
  assert.equal(T.notEnforced, T.instruction + T.coverage + T.form); assert.equal(T.items, T.enforced + T.notEnforced + T.implementation + T.runByAgents);
  assert.equal(T.runByAgents, 4);
  const label = 'not enforced ' + T.notEnforced + ': ' + T.instruction + ' instruction only \u00b7 ' + T.coverage + ' coverage only \u00b7 ' + T.form + ' form only';
  assert.ok(html.includes(label), label); assert.equal((html.match(/not enforced \d+:/g) || []).length, 1, 'one source');
  assert.ok(!/show only: instruction only/.test(html));
  for (const it of all(data)) assert.equal(it.state === 'instruction', it.enforcement === 'instruction only', it.id);
  const ne = html.split(' data-row ').slice(1).filter((r) => /data-ne="1"/.test(r)).length; assert.equal(ne, T.notEnforced);
  for (const n of ['code-review-planted-bug', 'plan-critic-gaps', 'research-unsourced-claim', 'two-build-tasks']) assert.equal(item(data, 'evals', n).state, 'agents', n);
});
test('R2 no self-evidence and no filename mentions: code files are implementation, a markdown file is not enforced by a .js that names it', () => {
  for (const it of all(data)) for (const e of [].concat(it.enforced, it.coverage, it.form, it.off).filter((x) => !(x.type === 'off' && it.kind === 'rule'))) assert.ok(e.id !== it.path && !(it.kind === 'rule' && e.id === it.name && e.type !== 'off'), it.id + ' is evidenced by itself: ' + e.label);
  for (const n of ['lib.js', 'cards.js', 'cli.js', 'kit.js', 'weekly.js', 'contents.js']) { const it = item(data, 'factory', n); assert.equal(it.state, 'implementation', n); assert.equal(it.kind, 'code', n); assert.equal([].concat(it.enforced, it.coverage, it.form).length, 0, n); }
  for (const n of ['risk-tiers.md', 'rubric.md']) { const it = item(data, 'factory', n); assert.equal(it.enforced.length, 0, n); assert.notEqual(it.state, 'implementation', n); }
  assert.ok(!all(data).some((i) => i.enforced.some((e) => e.type === 'code')));
  for (const f of ['decisions.js', 'guide.js', 'install.js', 'run-tests.js']) { const it = all(data).find((i) => i.tab === 'repo' && i.name.endsWith(f)); assert.equal(it.state, 'implementation', f); assert.equal(it.enforced.length + it.form.length, 0, f); }
  const r = rowOf(html, 'lib.js'); assert.ok(!/class="mb /.test(/<span class="en">([\s\S]*?)<\/span><span class="in">/.exec(r)[1]), 'a code row has no chip');
});
test('R3 a hand-made claim must be true: the item has to be named by what is claimed; the one that lied is gone', () => {
  let d = fixture(); putMap(d, { 'guides/code-style': [{ ref: 'rule:secrets', why: 'x' }] }); assert.match(tryBuild(d), /guides\/code-style: rule "secrets" does not cover guides\/code-style/);
  d = fixture(); putMap(d, { 'guides/code-style': ['rule:secrets'] }); assert.match(tryBuild(d), /guides\/code-style: rule "secrets" does not cover guides\/code-style/);
  d = fixture(); putMap(d, { 'guides/code-style': [{ ref: 'case:secret-write-blocked', why: 'x' }] }); assert.match(tryBuild(d), /case "secret-write-blocked" does not cover guides\/code-style/);
  d = fixture(); putMap(d, { 'guides/code-style': [{ ref: 'check:guards/context.js', why: 'x' }] }); assert.match(tryBuild(d), /check "guards\/context.js" does not read guides\/code-style/);
  d = fixture(); putMap(d, { 'guides/code-style': [{ ref: 'seal:workflow/hooks/flow-kit.js', why: 'x' }] }); assert.match(tryBuild(d), /seal "workflow\/hooks\/flow-kit.js" does not cover guides\/code-style/);
  d = fixture(); putMap(d, { 'guides/code-style': [{ ref: 'code:install.js', why: 'x' }] }); assert.match(tryBuild(d), /code is implementation, not evidence/);
  d = fixture(); putMap(d, { 'guides/code-style': [{ ref: 'rule:secrets' }] }); assert.match(tryBuild(d), /needs a "why"/);
  const m = JSON.parse(rd(path.join(ROOT, 'scripts', 'guide-enforcement.json')));
  for (const [k, v] of Object.entries(m.enforced)) for (const e of v) assert.ok(e.ref && e.why && e.why.length > 20, k + ' needs a ref and a why');
  assert.ok(Object.keys(m.enforced).length <= 5, 'only what has no owner stays in the map');
  const e1 = item(data, 'decisions', '0001'); assert.ok(e1.form.some((c) => c.id === 'install.js'), '0001 cites the gitignore check');
});
test('R3 the owner holds the claim: a rule or a case that covers a path that does not exist fails the build; a case that expects a rule to block must cover it', () => {
  const rule = (d, covers) => { const f = path.join(d, 'guards', 'rules', 'secrets.js'); fs.writeFileSync(f, rd(f).replace("id: 'secrets',", "id: 'secrets', covers: " + JSON.stringify(covers) + ',')); };
  let d = fixture(); rule(d, ['guides/nowhere']); assert.match(tryBuild(d), /guards\/rules\/secrets\.js: covers "guides\/nowhere", which does not exist/);
  d = fixture(); rule(d, ['guides/code-style']); assert.equal(tryBuild(d), null); assert.ok(item(build(d), 'guides', 'code-style').enforced.some((e) => e.id === 'secrets'));
  const cf = (d, f) => { const p = path.join(d, 'evals', 'cases', 'mechanics', 'secret-write-blocked.json'); const c = JSON.parse(rd(p)); f(c); fs.writeFileSync(p, JSON.stringify(c)); };
  d = fixture(); cf(d, (c) => { c.covers = ['nowhere/x.md']; }); assert.match(tryBuild(d), /secret-write-blocked\.json: covers "nowhere\/x.md", which does not exist/);
  d = fixture(); cf(d, (c) => { delete c.covers; }); assert.match(tryBuild(d), /secret-write-blocked\.json: expects rule "secrets" to block but does not cover guards\/rules\/secrets\.js/);
});
test('R4 the real enforcers are linked, from a covers field in each mechanics case, whatever the expected verb', () => {
  const ids = (it) => it.enforced.filter((e) => e.type === 'case').map((e) => e.id).sort();
  assert.deepEqual(ids(item(data, 'guards', 'independence')), ['author-review-refused', 'main-review-refused', 'plan-needs-critic']);
  assert.deepEqual(ids(item(data, 'guards', 'flow-turn')), ['approval-while-agent-runs', 'close-needs-receipt']);
  assert.ok(ids(item(data, 'guards', 'config-rules')).includes('rules-ok-needed')); assert.ok(ids(item(data, 'guards', 'flow-proof')).includes('seal-break-healed')); assert.ok(ids(item(data, 'guards', 'weekly-check')).includes('weekly-check-silent'));
  assert.ok(ids(item(data, 'team', 'codebase-owner')).includes('author-review-refused') && ids(item(data, 'team', 'definition-checker')).includes('plan-needs-critic'));
  for (const c of fs.readdirSync(path.join(ROOT, 'evals', 'cases', 'mechanics'))) assert.ok(Array.isArray(JSON.parse(rd(path.join(ROOT, 'evals', 'cases', 'mechanics', c))).covers), c + ' has covers');
  assert.equal(item(data, 'guards', 'secrets').state, 'implementation');
});
test('R5 an off-by-default rule says so and enforces nothing; the legend says it', () => {
  const np = item(data, 'guards', 'no-poll'); assert.ok(np.off.some((c) => /off by default/.test(c.label)), 'chip'); assert.equal(np.enforced.length, 0);
  assert.match(rowOf(html, 'no-poll'), /class="mb off"[^>]*>[^<]*off by default/);
  const d = fixture(); const f = path.join(d, 'guards', 'rules', 'no-poll.js'); fs.writeFileSync(f, rd(f).replace("id: 'no-poll',", "id: 'no-poll', covers: ['guides/code-style'],"));
  const it = item(build(d), 'guides', 'code-style'); assert.equal(it.enforced.length, 0); assert.ok(it.off.some((c) => c.id === 'no-poll')); assert.notEqual(it.state, 'enforced');
});
test('R6 an untracked local folder does not break the build: in git only tracked and staged folders count; outside git, an ignore list and .gitignore', () => {
  const g = fixture(); gitIn(g, 'init', '-q'); gitIn(g, 'add', '-A'); assert.equal(tryBuild(g), null, 'a clean git copy builds');
  fs.mkdirSync(path.join(g, '.vscode')); fs.writeFileSync(path.join(g, '.vscode', 'settings.json'), '{}'); fs.mkdirSync(path.join(g, 'scratch')); fs.writeFileSync(path.join(g, 'scratch', 'a.txt'), 'x');
  assert.equal(tryBuild(g), null, 'untracked folders are not walked in git (cdup "' + gitIn(g, 'rev-parse', '--show-cdup').stdout.trim() + '", ' + gitIn(g, 'ls-files').stdout.split('\n').length + ' files listed)');
  gitIn(g, 'add', 'scratch'); assert.match(tryBuild(g), /folder scratch\/ is claimed by no tab/);
  const f = fixture(); fs.mkdirSync(path.join(f, '.vscode')); fs.mkdirSync(path.join(f, 'node_modules', 'x'), { recursive: true }); fs.mkdirSync(path.join(f, 'cache')); fs.writeFileSync(path.join(f, '.gitignore'), rd(path.join(ROOT, '.gitignore')) + 'cache/\n');
  assert.equal(tryBuild(f), null, 'outside git: dot folders, node_modules and ignored folders are skipped');
  fs.mkdirSync(path.join(f, 'newthing')); assert.match(tryBuild(f), /folder newthing\/ is claimed by no tab/);
});
test('R7 a description folded over several lines fails the build at the frontmatter, naming the line count; missing and over 200 still fail', () => {
  const m = G.front('---\nname: n\ndescription: >-\n  one\n  two\nx: y\n---\n'); assert.equal(m.description, 'one two'); assert.equal(m.lines.description, 2);
  assert.equal(G.front('---\nname: n\ndescription: one\n---\n').lines.description, 1);
  const d = fixture(); guide(d, 'folded', 'name: folded\napplies: any task\ndescription: >-\n  Use when a description\n  is folded over lines.'); assert.match(tryBuild(d), /guides\/folded: the description spans 2 lines in its frontmatter/);
});
test('R8 page polish: the layers table is collapsed with a one-line summary, hidden chips show "+N", a link never sits inside a role=button, the expand control is a real button', () => {
  const gp = html.split('id="p-guards"')[1].split('</section>')[0]; assert.match(gp, /<details class="ex wide"><summary>What is caught, and when[^<]*<span[^>]*>[^<]*Blocked before/);
  const fl = rowOf(html, 'flow'); assert.match(fl, /<button type="button" class="mb more"[^>]*>\+\d+<\/button>/); assert.ok((fl.match(/class="mb [^"]*x"/g) || []).length >= 3, 'the rest are in the page, hidden until +N');
  assert.ok(!/role="button"/.test(html)); for (const r of html.split(' data-row ').slice(1)) assert.match(r, /<button type="button" class="tgl" aria-expanded="false" aria-controls="d-/);
  assert.ok(!/<(a|button)[^>]*>(?:(?!<\/button>)[\s\S])*<a /.test(html.replace(/<script>[\s\S]*<\/script>/, '').replace(/<nav[\s\S]*?<\/nav>/, '')), 'no link inside a button');
});
test('R8 --check also verifies the generated block of guards/README.md', () => {
  const d = fixture(); const o = { hooks: false }; G.write(d, o); assert.deepEqual(G.check(d, o), []);
  const f = path.join(d, 'guards', 'README.md'); fs.writeFileSync(f, rd(f).replace('| no-poll |', '| no-poll-x |')); assert.match(G.check(d, o).join('\n'), /guards\/README\.md.*out of date.*node guards\/context\.js --rules --write/);
});
test('R9 size: the page holds its data once and docs/guide.json is gone; --json prints it on demand', () => {
  assert.ok(!fs.existsSync(path.join(ROOT, 'docs', 'guide.json'))); assert.ok(html.length < 257000, 'the page is ' + html.length + ' bytes: under half of the 514 KB the page and its json took');
  assert.ok(!/ data-t="/.test(html), 'no copy of the text for the filter'); const d = fixture(); G.write(d, { hooks: false }); assert.ok(!fs.existsSync(path.join(d, 'docs', 'guide.json')));
  const r = cp.spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'guide.js'), '--json'], { encoding: 'utf8', env: Object.assign({}, process.env, { HOME, USERPROFILE: HOME }) }); assert.equal(r.status, 0, r.stderr); assert.equal(JSON.parse(r.stdout).tabs.length, 9);
});
