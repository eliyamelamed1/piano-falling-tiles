'use strict';
// The chat pack (flow-chat.skill) ships the SAME page builder as the flow skill, taken at pack time, so the two can never drift.
// These tests build the pack, unzip it into a temp dir and run the builder from there, the way flow-chat/SKILL.md tells the chat agent to.
const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path'); const cp = require('child_process');
const ROOT = path.resolve(__dirname, '..');
const FLOW = path.join(ROOT, 'workflow', 'skills', 'flow'); const CHAT = path.join(ROOT, 'workflow', 'skills', 'flow-chat');
const { plan } = require('./workflow/plan-fixture');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p)).replace(/\\/g, '/');
const { readZip } = require('./zip-reader');
const SHARED = ['build-page.js', 'plan-page.js', 'page-template.html', 'plan-template.html'];
const fx = (n) => JSON.parse(fs.readFileSync(path.join(FLOW, 'test', 'fixtures', n + '.json'), 'utf8'));

let packed; // built once: { out, skill }
function pack() {
  if (packed) return packed;
  const home = tmp('chatpack-home-'); const out = tmp('chatpack-out-'); const dir = tmp('chatpack-unzip-');
  const env = Object.assign({}, process.env, { HOME: home, USERPROFILE: home }); delete env.FLOW_HOOK; delete env.CLAUDE_PROJECT_DIR;
  const r = cp.spawnSync(process.execPath, [path.join(ROOT, 'install.js'), '--chat', out], { encoding: 'utf8', env }); assert.equal(r.status, 0, r.stderr);
  const z = readZip(fs.readFileSync(out + '/flow-chat.skill')); // read in node: Windows has no `unzip`
  for (const [name, data] of Object.entries(z)) { const f = path.join(dir, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); }
  return (packed = { out, dir, skill: dir + '/flow-chat' });
}
/** The command SKILL.md tells the chat agent to run: the first backticked `node build-page.js <kind> --dir <workdir> ...` pattern. */
function skillCommand() {
  const m = /`(node build-page\.js <kind> --dir <workdir>[^`]*)`/.exec(fs.readFileSync(path.join(CHAT, 'SKILL.md'), 'utf8')); assert.ok(m, 'SKILL.md has the build command pattern');
  return m[1];
}
/** Runs that command from the unzipped pack for a page kind and a work dir holding .flow/<kind>.json. */
function run(kind, workdir, data) {
  fs.mkdirSync(workdir + '/.flow', { recursive: true }); fs.writeFileSync(workdir + '/.flow/' + kind + '.json', JSON.stringify(data));
  const parts = skillCommand().replace('<kind>', kind).replace('<workdir>', workdir).split(/\s+/); assert.equal(parts[0], 'node');
  const r = cp.spawnSync(process.execPath, parts.slice(1), { cwd: pack().skill, encoding: 'utf8' });
  return { status: r.status, out: r.stdout, err: r.stderr, html: fs.existsSync(workdir + '/.flow/' + kind + '.html') ? fs.readFileSync(workdir + '/.flow/' + kind + '.html', 'utf8') : '' };
}
const chatPlan = (type) => plan((d) => { d.type = type; if (type === 'research') { delete d.spec.canBreak; d.tasks.forEach((t) => { delete t.files; }); } });

test('flow-chat.skill holds the builder, both templates and the chat texts; the builder files are byte-identical to the flow skill', () => {
  const { skill } = pack();
  for (const f of SHARED) { assert.ok(fs.existsSync(skill + '/' + f), f); assert.deepEqual(fs.readFileSync(skill + '/' + f), fs.readFileSync(path.join(FLOW, f)), f + ' differs from workflow/skills/flow'); }
  for (const f of ['SKILL.md', 'checklists.md', 'pages.md', 'PROJECT-RULES.template.md']) assert.ok(fs.existsSync(skill + '/' + f), f);
});

test('no builder or template file in workflow/skills/flow-chat duplicates one of workflow/skills/flow (the texts SKILL.md and pages.md are the chat\'s own)', () => {
  const flow = new Set(fs.readdirSync(FLOW)); const dup = fs.readdirSync(CHAT).filter((f) => flow.has(f) && !f.endsWith('.md'));
  assert.deepEqual(dup, [], 'duplicated by name: ' + dup.join(', '));
});

test('SKILL.md names the build command, and the pack runs it', () => { assert.match(skillCommand(), /^node build-page\.js <kind> --dir <workdir> --reply ok$/); });

for (const type of ['build', 'code', 'research']) {
  test('unzipped pack: a ' + type + ' plan builds in the new short format with the chat reply wording', () => {
    const wd = tmp('chatwork-'); const r = run('plan', wd, chatPlan(type)); assert.equal(r.status, 0, r.err); const s = r.html;
    assert.deepEqual([...s.matchAll(/data-short="(\w+)"/g)].map((m) => m[1]), ['problem', 'fix', 'first']);
    assert.deepEqual([...s.matchAll(/data-spec="(\w+)"/g)].map((m) => m[1]), ['solve', 'today', 'suggest', 'after', 'done', 'not']);
    const d = chatPlan(type);
    assert.deepEqual([...s.matchAll(/<li data-ticket="([^"]+)">/g)].map((m) => m[1]), d.tasks.map((t) => t.id));
    for (const t of d.tasks) assert.match(s, new RegExp('data-ticket="' + t.id + '"[\\s\\S]*?class="chip mdl">' + t.model.split(' ')[0] + '<'));
    assert.ok(s.includes('data-stop'), 'stop line'); assert.match(s, /<details>/, 'folded depth'); assert.match(s, /<textarea id="note"/, 'notes box');
    assert.equal((s.match(/data-break="/g) || []).length, type === 'research' ? 0 : 3, 'can-break rows');
    assert.match(s, /<code id="reply">ok<\/code>/); assert.doesNotMatch(s, /\/flow ok/, 'no Claude Code command in a chat page');
    assert.match(s, /Reply <b>ok<\/b>/);
    assert.ok(fs.existsSync(wd + '/.flow/plan.html'));
  });
}

test('unzipped pack: build and code plans without canBreak are refused, research is not', () => {
  for (const type of ['build', 'code']) {
    const d = chatPlan(type); delete d.spec.canBreak; const wd = tmp('chatwork-'); const r = run('plan', wd, d);
    assert.equal(r.status, 1, type); assert.match(r.err, /canBreak/); assert.equal(r.html, '', 'nothing built');
  }
  const d = chatPlan('research'); assert.equal(run('plan', tmp('chatwork-'), d).status, 0);
});

test('unzipped pack: questions and explain pages build, and the explain page asks for the chat reply', () => {
  const q = run('questions', tmp('chatwork-'), fx('questions')); assert.equal(q.status, 0, q.err); assert.match(q.html, /<title>[^<]*Lock an account/);
  const x = run('explain', tmp('chatwork-'), fx('explain')); assert.equal(x.status, 0, x.err); assert.match(x.html, /then ok\./); assert.doesNotMatch(x.html, /\/flow ok/);
});

test('the builder keeps /flow ok as the default reply, and --reply works before the page kind too', () => {
  const wd = tmp('chatwork-'); fs.mkdirSync(wd + '/.flow'); fs.writeFileSync(wd + '/.flow/plan.json', JSON.stringify(plan()));
  const b = path.join(FLOW, 'build-page.js');
  let r = cp.spawnSync(process.execPath, [b, 'plan', '--dir', wd], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr);
  const dflt = fs.readFileSync(wd + '/.flow/plan.html', 'utf8'); assert.match(dflt, /<code id="reply">\/flow ok<\/code>/); assert.match(dflt, /Reply <b>\/flow ok<\/b>/);
  r = cp.spawnSync(process.execPath, [b, '--reply', 'ok "yes"', '--dir', wd, 'plan'], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr);
  const s = fs.readFileSync(wd + '/.flow/plan.html', 'utf8'); assert.match(s, /<code id="reply">ok &quot;yes&quot;<\/code>/); assert.match(s, /\|\|"ok \\"yes\\""/, 'the script keeps the same reply, escaped');
});

test('pages.md: its plan.json example builds, and every field it shows is one the builder reads', () => {
  const doc = fs.readFileSync(path.join(CHAT, 'pages.md'), 'utf8'); const blocks = [...doc.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]));
  const ex = blocks.find((b) => b.tasks); assert.ok(ex, 'a plan.json example');
  const B = require(path.join(FLOW, 'build-page.js')); assert.deepEqual(B.validate('plan', ex), []); assert.ok(B.render('plan', ex).includes('data-stop'));
  const src = SHARED.filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(path.join(FLOW, f), 'utf8')).join('\n');
  const keys = new Set(); const walk = (o) => { if (Array.isArray(o)) o.forEach(walk); else if (o && typeof o === 'object') for (const k of Object.keys(o)) { keys.add(k); walk(o[k]); } }; walk(ex);
  for (const k of keys) assert.match(src, new RegExp('\\b' + k + '\\b'), 'builder does not read "' + k + '"');
  for (const k of ['short', 'canBreak', 'delivers', 'covers', 'model', 'tests', 'does']) assert.ok(keys.has(k), 'pages.md example shows ' + k);
});
