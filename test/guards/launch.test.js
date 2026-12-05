'use strict';
// guards/launch.js: one command per event runs the engine, the independence guard and the generic rules in one process,
// in a fixed order, and gives one answer.
const test = require('node:test'); const assert = require('node:assert');
const H = require('./helper');
const { fs, path, project, config, launch, pre, bash, stop, say, cli, setState, firings, atPlan, installInto, tmp } = H;
const KEY = 'sk-' + 'ant-' + 'a1B2'.repeat(8); // built here so this file never holds a key-shaped string

test('Two rules firing on one edit run once each and give one answer', () => {
  const d = project(); atPlan(d); // no project file may change before the plan is approved: flow-guard blocks the edit
  const r = pre(d, 'Write', { file_path: d + '/src/login.js', content: 'const k = "' + KEY + '";\n' });
  assert.equal(r.code, 2);
  assert.equal((r.err.match(/Blocked:/g) || []).length, 1, 'one reason: ' + r.err);
  assert.match(r.err, /^\[flow-guard\] Blocked: the plan is not approved yet/, 'the engine comes first');
  assert.doesNotMatch(r.err, /\[secrets\]/);
  const f = firings(d).filter((x) => x.event === 'PreToolUse');
  assert.deepEqual(f.map((x) => x.rule).sort(), ['flow-guard', 'secrets'], 'each rule ran once and was logged once');
  assert.ok(f.every((x) => x.outcome === 'blocked'));
});

test('A rule switched off in the config does not run', () => {
  const on = project(); const off = project({ rules: { secrets: false } });
  const write = (d) => pre(d, 'Write', { file_path: d + '/src/a.js', content: 'token = "' + KEY + '"' });
  const a = write(on); assert.equal(a.code, 2); assert.match(a.err, /^\[secrets\] Blocked: this writes something that looks like a key or password/);
  assert.equal(write(off).code, 2, 'not accepted yet: still on'); say(off, 'rules ok'); // the user accepts the switch (rules-off.js)
  const seen = firings(off).filter((x) => x.rule === 'secrets').length;
  const b = write(off); assert.equal(b.code, 0, b.err);
  assert.equal(firings(off).filter((x) => x.rule === 'secrets').length, seen, 'not run, not logged');
});

test('An engine rule cannot be switched off: its key is refused with one warning line', () => {
  const d = project({ rules: { 'flow-guard': false, independence: false } }); atPlan(d);
  assert.equal(pre(d, 'Edit', { file_path: d + '/src/login.js', old_string: 'a', new_string: 'b' }).code, 2, 'still blocks');
  const out = say(d, 'what is next?').out;
  const warn = out.split('\n').filter((l) => /cannot switch off/.test(l));
  assert.equal(warn.length, 1, out);
  assert.match(warn[0], /^\[guards\] agentio\.config\.json: "rules" cannot switch off flow-guard, independence \(engine safety\); the keys are ignored\.$/);
});

test('A rule tagged code only does not run on a research task', () => {
  // The test file is already there (no-skip-tests lets a brand-new file hold a skip).
  const add = (d) => { fs.mkdirSync(d + '/test', { recursive: true }); fs.writeFileSync(d + '/test/a.test.js', "test('a', () => {})\n"); return pre(d, 'Edit', { file_path: d + '/test/a.test.js', old_string: "test('a', () => {", new_string: "test.only('a', () => {" }); };
  const none = project(); const r1 = add(none);
  assert.equal(r1.code, 2, 'no flow open: the rule runs (it is harmless without a flow)'); assert.match(r1.err, /^\[no-skip-tests\] Blocked: this adds a skip/);
  const research = project(); cli(research, 'start', 'research', 'compare two libraries'); setState(research, { phase: 'work' });
  const r2 = add(research); assert.equal(r2.code, 0, r2.err);
  assert.deepEqual(firings(research).filter((x) => x.rule === 'no-skip-tests'), []);
  const feature = project(); cli(feature, 'start', 'feature', 'x'); setState(feature, { phase: 'work' });
  assert.match(add(feature).err, /\[no-skip-tests\]/, 'a code task runs it');
});

test('One answer per event: context text from several rules is joined; a Stop with nothing to say passes', () => {
  const d = project(); const r = say(d, 'hello');
  assert.equal(r.code, 0); assert.match(r.out, /No flow is open/);
  assert.equal(stop(d).code, 0);
  assert.equal(bash(d, 'ls -la').code, 0);
});

// Windows runner: node starts slower and every file call costs more; measured 167-258 ms there when the installed run spawns all
// suites at once (Linux: well under 150). The budget is per platform so a real slowdown still fails on both.
const EVENT_MS = process.platform === 'win32' ? 500 : 150;
test('Time per event: a normal command, a prompt and a stop each take under 150 ms with node start', () => {
  const d = project(); const t = (f) => { const a = []; for (let i = 0; i < 5; i++) { const s = process.hrtime.bigint(); f(); a.push(Number(process.hrtime.bigint() - s) / 1e6); } return a.sort((x, y) => x - y)[2]; };
  const ms = { PreToolUse: t(() => bash(d, 'ls src')), UserPromptSubmit: t(() => say(d, 'hello')), Stop: t(() => stop(d)) };
  for (const [ev, m] of Object.entries(ms)) assert.ok(m < EVENT_MS, ev + ' took ' + m.toFixed(0) + ' ms (median of 5, budget ' + EVENT_MS + ')');
});

/** A repo with the kit installed and one extra rule file dropped into its live guards. */
function withRule(name, body) {
  const repo = tmp('guardsrepo-'); const r = installInto(repo); assert.equal(r.status, 0, r.stderr + r.stdout);
  fs.writeFileSync(repo + '/.claude/guards/rules/' + name + '.js', body);
  return { repo, launcher: repo + '/.claude/guards/launch.js' };
}
test('A rule that throws fails closed on PreToolUse and open (one line) on a prompt or a stop', () => {
  const k = withRule('boom', "module.exports = { id: 'boom', event: ['PreToolUse', 'UserPromptSubmit', 'Stop'], applies: 'any task', defaultOn: true, run() { throw new Error('kaput'); } };\n");
  const r = bash(k.repo, 'ls', { launcher: k.launcher }); assert.equal(r.code, 2);
  assert.match(r.err, /^\[boom\] Blocked: the rule failed \(kaput\), so the call is blocked/);
  const p = say(k.repo, 'hello', { launcher: k.launcher }); assert.equal(p.code, 0);
  assert.equal(p.out.split('\n').filter((l) => /^\[guards\] Rule boom failed \(kaput\); it was skipped\.$/.test(l)).length, 1, p.out);
  const s = stop(k.repo, { launcher: k.launcher }); assert.equal(s.code, 0); assert.match(s.err, /Rule boom failed \(kaput\); it was skipped/);
  assert.ok(H.firings(k.repo).some((x) => x.rule === 'boom' && x.outcome === 'error'));
});
test('The per-turn cap: a flood of low-priority rule text is cut with one line; the phase text stays', () => {
  const k = withRule('chatty', "module.exports = { id: 'chatty', event: 'UserPromptSubmit', applies: 'any task', defaultOn: true, run() { return { context: 'x'.repeat(3000) }; } };\n");
  const c = JSON.parse(fs.readFileSync(k.repo + '/agentio.config.json', 'utf8')); c.contextBudget.perTurnChars = 1000; config(k.repo, c);
  const out = say(k.repo, 'hello', { launcher: k.launcher }).out;
  assert.match(out, /No flow is open/, 'the phase text comes before the rules\' text');
  assert.doesNotMatch(out, /x{3000}/); assert.ok(out.length <= 1000 + 200, out.length);
  assert.match(out, /^\[guards\] 1 text dropped \(chatty\): this turn's text was over contextBudget\.perTurnChars \(1000\)\.$/m);
  assert.ok(H.firings(k.repo).some((x) => x.rule === 'chatty' && x.outcome === 'dropped'), 'the firings log says dropped, not context');
  assert.ok(!H.firings(k.repo).some((x) => x.rule === 'chatty' && x.outcome === 'context'));
  c.contextBudget.perTurnChars = 9000; config(k.repo, c);
  assert.match(say(k.repo, 'hello', { launcher: k.launcher }).out, /x{3000}/, 'under the cap it is kept');
});
test('The per-turn cap: a long multi-line low-priority text is shortened to its first lines that fit, with the note', () => {
  const G = require(path.join(H.ROOT, 'guards', 'launch.js'));
  const r = G.cap([{ id: 'p', priority: G.PHASE, text: 'phase' }, { id: 'long', priority: G.OTHER, text: Array.from({ length: 40 }, (_, i) => 'line ' + i + ' ' + 'y'.repeat(20)).join('\n') }], 400);
  assert.match(r.text, /^phase\nline 0 y+\nline 1 y+\n/); assert.doesNotMatch(r.text, /line 39/);
  assert.match(r.text, /^\[guards\] 1 text shortened \(long\): this turn's text was over contextBudget\.perTurnChars \(400\)\.$/m);
});
test('The per-turn cap yields to the answer and the alarms: they are never dropped, even past the cap', () => {
  const G = require(path.join(H.ROOT, 'guards', 'launch.js'));
  const r = G.cap([{ id: 'a', priority: G.ANSWER, text: 'A'.repeat(300) }, { id: 'b', priority: G.ALARM, text: 'B'.repeat(300) }, { id: 'c', priority: G.PHASE, text: 'C'.repeat(50) }], 200);
  assert.match(r.text, /A{300}\nB{300}\n/); assert.doesNotMatch(r.text, /C{50}/); assert.match(r.text, /1 text dropped \(c\)/);
});
/** A home with project my-app in build and other-app whose state is damaged (one alarm). */
function busyHome(budget) {
  const home = tmp('caphome-'); config(home, Object.assign({ home: true }, budget ? { contextBudget: { perTurnChars: budget } } : {}));
  const mk = (n) => { const p = home + '/projects/' + n; fs.mkdirSync(p, { recursive: true }); fs.writeFileSync(p + '/package.json', '{}'); return p; };
  const a = mk('my-app'); const b = mk('other-app'); atPlan(a);
  H.setState(a, { phase: 'build', approvals: { plan: true, explain: false }, approvedPlan: H.L.planHash(a), current: 'T1', tasks: H.TASKS.map((t) => Object.assign({ redSeen: true }, t)) });
  require(path.join(H.ROOT, 'workflow', 'hooks', 'flow-seal.js')).sealPlan(a, H.state(a)); H.L.writeState(a, H.state(a));
  fs.writeFileSync(H.L.statePath(b), '{broken');
  return { home, a, b };
}
test('The answer to "push ok" is shown in a home, with the alarm and the phase text, even under a tiny cap', () => {
  const w = busyHome(300); const out = launch('UserPromptSubmit', w.a, { prompt: 'push ok my-app' }, { root: w.home }).out;
  assert.match(out, /^\[flow\] Approved by the user's message: one push to main of project my-app\.$/m);
  assert.match(out, /^\[push-main\] The user allowed one push to main of my-app \(within 10 minutes; one push only\)\.$/m);
  assert.match(out, /^\[flow\] The flow state of other-app is damaged/m, 'the alarm');
  assert.match(out, /^\[guards\] .*dropped \(flow-turn\): this turn's text was over contextBudget\.perTurnChars \(300\)\.$/m, 'the phase text gave way, and the note says so');
});
test('An approval, an alarm and the phase line together fit the shipped perTurnChars with room to spare (the measured worst case)', () => {
  const ex = JSON.parse(fs.readFileSync(path.join(H.ROOT, 'agentio.config.example.json'), 'utf8')); const cap = ex.contextBudget.perTurnChars;
  assert.ok(Number.isInteger(cap)); assert.match(ex._help, /perTurnChars/);
  const w = busyHome(cap); const out = launch('UserPromptSubmit', w.a, { prompt: 'push ok my-app' }, { root: w.home }).out;
  for (const re of [/Approved by the user's message: one push/, /The user allowed one push/, /The flow state of other-app is damaged/, /\[flow\] Task: add login/, /4\. Build \(Current\)/]) assert.match(out, re);
  assert.doesNotMatch(out, /shortened|dropped/, 'nothing gave way');
  const n = out.split(H.ROOT).join('').split(w.home).join('').length; // paths differ per machine: room is left for them
  assert.ok(n + 300 <= cap, n + ' + room for paths > ' + cap); assert.ok(cap - n <= 800, 'the cap is measured, not arbitrary (' + n + ' of ' + cap + ')');
});
test('Rules switched off for the project are named in one short line on every prompt', () => {
  const d = project({ rules: { secrets: false, 'env-files': false, 'no-poll': true } }); say(d, 'rules ok'); const out = say(d, 'hello').out;
  const line = out.split('\n').filter((l) => /^\[guards\] Rules off here:/.test(l));
  assert.deepEqual(line, ['[guards] Rules off here: env-files, secrets']); assert.ok(line[0].length <= 70);
  const all = project({ rules: { secrets: false, 'env-files': false, 'force-push': false, 'no-bypass': false, 'push-main': false, 'rm-root': false, prepush: false, 'no-skip-tests': false } });
  say(all, 'rules ok'); const l2 = say(all, 'hi').out.split('\n').find((l) => /Rules off here/.test(l)); assert.ok(l2.length <= 70, l2); assert.match(l2, /\+\d+$/);
  assert.doesNotMatch(say(project(), 'hi').out, /Rules off/);
});
test('config-rules: an agent write that switches a rule off is blocked, flow or no flow; other keys stay editable', () => {
  const d = project({ rules: { 'no-poll': true }, language: 'English' }); const f = d + '/agentio.config.json'; const now = fs.readFileSync(f, 'utf8');
  const why = /^\[config-rules\] Blocked: this switches off secrets in agentio\.config\.json: a rule can be switched off only by the user editing the file\./;
  let r = pre(d, 'Write', { file_path: f, content: JSON.stringify({ rules: { 'no-poll': true, secrets: false } }) }); assert.equal(r.code, 2); assert.match(r.err, why);
  r = pre(d, 'Edit', { file_path: f, old_string: '"no-poll": true', new_string: '"no-poll": true, "secrets": false' }); assert.equal(r.code, 2); assert.match(r.err, why);
  r = pre(d, 'MultiEdit', { file_path: f, edits: [{ old_string: '"no-poll": true', new_string: '"no-poll": false' }] }); assert.equal(r.code, 2); assert.match(r.err, /switches off no-poll/);
  r = pre(d, 'Edit', { file_path: f, old_string: '"no-poll": true', new_string: '' }); assert.equal(r.code, 2, 'taking a true away');
  for (const cmd of ['echo \'{"rules":{"secrets":false}}\' > agentio.config.json', 'node -e "require(\'fs\').writeFileSync(\'agentio.config.json\', \'{}\')"', 'sed -i s/x/y/ agentio.config.json'])
    { r = bash(d, cmd); assert.equal(r.code, 2, cmd); assert.match(r.err, /^\[config-rules\] Blocked: this shell command may write agentio\.config\.json/); }
  assert.equal(pre(d, 'Edit', { file_path: f, old_string: '"English"', new_string: '"Hebrew"' }).code, 0, 'another key, no flow open');
  assert.equal(bash(d, 'cat agentio.config.json').code, 0, 'reading it');
  assert.equal(fs.readFileSync(f, 'utf8'), now);
  cli(d, 'start', 'feature', 'x'); r = pre(d, 'Write', { file_path: f, content: '{"rules":{"secrets":false}}' }); assert.equal(r.code, 2);
});
test('The rules list: every rule has an id, an event, applies and defaultOn; engine rules come first and are not switchable', () => {
  const G = require(path.join(H.ROOT, 'guards', 'launch.js'));
  const rules = G.listRules();
  for (const r of rules) {
    assert.match(r.id, /^[a-z][a-z-]*$/); assert.ok([].concat(r.event).every((e) => ['UserPromptSubmit', 'PreToolUse', 'Stop'].includes(e)), r.id);
    assert.ok(['any task', 'code only'].includes(r.applies), r.id); assert.equal(typeof r.defaultOn, 'boolean'); assert.equal(typeof r.run, 'function');
  }
  const ids = rules.map((r) => r.id);
  assert.deepEqual(ids.slice(0, 4), ['flow-turn', 'flow-guard', 'flow-proof', 'independence']);
  // config-rules is locked too (changed on purpose: it keeps the switches the user's).
  assert.deepEqual(rules.filter((r) => !G.switchable(r)).map((r) => r.id).sort(), ['config-rules', 'flow-guard', 'flow-proof', 'flow-turn', 'independence']);
  for (const id of ['config-rules', 'secrets', 'force-push', 'no-bypass', 'push-main', 'rm-root', 'env-files', 'no-poll', 'no-skip-tests', 'prepush']) assert.ok(ids.includes(id), id);
});
test('guards/README.md lists every rule as the rule files say (node guards/context.js --rules --write)', () => {
  assert.ok(require(path.join(H.ROOT, 'guards', 'context.js')).readmeCurrent(), 'run: node guards/context.js --rules --write');
});
test('The launcher run by hand is blocked like any hook, flow open or not', () => {
  const k = tmp('guardsrepo-'); assert.equal(installInto(k).status, 0); const opts = { launcher: k + '/.claude/guards/launch.js' };
  for (const c of ['echo {} | node .claude/guards/launch.js UserPromptSubmit', 'bash -c "node .claude/guards/launch.js Stop"', 'node -e "require(\'./.claude/guards/launch\')"']) {
    const r = bash(k, c, opts); assert.equal(r.code, 2, c); assert.match(r.err, /^\[flow-guard\] Blocked: this runs a kit hook by hand/, c);
  }
  for (const c of ['node .claude/guards/context.js', 'node .claude/hooks/flow-state.js status']) assert.equal(bash(k, c, opts).code, 0, c);
});
test('A stop with a damaged flow state is not silent: the prompt\'s one line goes to the user (systemMessage); the stop goes through', () => {
  const d = project(); fs.mkdirSync(H.L.stateHome(), { recursive: true }); fs.writeFileSync(H.L.statePath(d), '{broken');
  const line = say(d, 'hi').out.split('\n').find((l) => /is damaged/.test(l));
  assert.match(line, /^\[flow\] The flow state of guardsproj-\w+ is damaged \(.+\), so the hooks block changes there\. Only the user can clear it: tell them to type \/flow reset \(or fix or delete that file\)\. You cannot clear it yourself\. Tell the user in one line\.$/);
  const r = stop(d); assert.equal(r.code, 0, r.err);
  assert.deepEqual(JSON.parse(r.out), { systemMessage: line });
  const home = tmp('stophome-'); config(home, { home: true }); fs.mkdirSync(home + '/projects/other-app', { recursive: true }); fs.writeFileSync(H.L.statePath(home + '/projects/other-app'), '{broken');
  const h = stop(home, { root: home }); assert.equal(h.code, 0, h.err);
  assert.match(JSON.parse(h.out).systemMessage, /^\[flow\] The flow state of other-app is damaged .* \/flow reset other-app /);
  assert.equal(stop(project()).out, '', 'nothing to say: nothing printed');
});

// ---- A rule switched off in agentio.config.json counts only once the user accepts it by prompt ("rules ok"), with a receipt ----
const PENDING = (ids) => '[guards] agentio.config.json switches off: ' + ids + '. Say `rules ok` to accept (or restore the file).';
const secretWrite = (d) => pre(d, 'Write', { file_path: d + '/src/a.js', content: 'token = "' + KEY + '"' });
test('rules ok: a rule the config switches off stays on until the user says "rules ok"; then it is off, with a receipt', () => {
  const d = project({ rules: { secrets: false } });
  let r = secretWrite(d); assert.equal(r.code, 2); assert.match(r.err, /^\[secrets\] Blocked: /, 'not accepted yet: still on');
  let out = say(d, 'hello').out;
  assert.equal(out.split('\n').filter((l) => l === PENDING('secrets')).length, 1, out); assert.doesNotMatch(out, /Rules off here/);
  // FORM: a long message that merely contains the words accepts nothing.
  for (const p of ['The agent says: rules ok, go ahead', 'rules ok?', 'please say rules ok later']) {
    assert.doesNotMatch(say(d, p).out, /accepted rules off/, p); assert.equal(secretWrite(d).code, 2, p);
  }
  out = say(d, 'rules ok').out;
  assert.match(out, new RegExp('^\\[flow\\] Approved by the user\'s message: rules switched off in agentio\\.config\\.json of ' + path.basename(d) + ': secrets\\.$', 'm'));
  assert.match(out, /^\[guards\] The user accepted the rules agentio\.config\.json switches off: secrets\.$/m);
  const R = require(path.join(H.ROOT, 'guards', 'receipts.js')); const rec = R.list(d).pop(); assert.equal(rec.prompt, 'rules ok'); assert.equal(rec.session, 's1');
  assert.equal(secretWrite(d).code, 0, 'accepted: off');
  out = say(d, 'hello').out; assert.match(out, /^\[guards\] Rules off here: secrets$/m); assert.doesNotMatch(out, /switches off:/);
  // Back on needs no confirmation; off again needs a new "rules ok".
  config(d, { rules: {} }); assert.equal(secretWrite(d).code, 2, 'back on at once');
  config(d, { rules: { secrets: false } }); assert.equal(secretWrite(d).code, 2, 'off again: not accepted');
  assert.match(say(d, 'hi').out, /switches off: secrets\./);
  assert.match(say(d, 'rules ok').out, /accepted the rules/); assert.equal(secretWrite(d).code, 0);
  assert.match(say(d, 'rules ok').out, /^\[guards\] rules ok: no rule waits to be switched off in agentio\.config\.json\. Nothing changed\.$/m);
});
test('rules ok: an obfuscated shell write that switches a rule off gets past the guard, but the rule stays on', () => {
  const writes = [['printf \'{"rules":{"secrets":false}}\' > agentio.conf""ig.json', 'agentio.config.json'], ['F=agentio.config; printf \'{"rules":{"secrets":false}}\' > $F.json', 'agentio.config.json'], ['printf \'{"rules":{"secrets":false}}\' > agentio.confi?.json', 'agentio.config.json']];
  for (const [cmd] of writes) {
    const d = project({ language: 'English' });
    assert.equal(bash(d, cmd).code, 0, 'the guard cannot tell (no flow open): ' + cmd);
    fs.writeFileSync(d + '/agentio.config.json', '{"rules":{"secrets":false}}'); // what the shell did
    const r = secretWrite(d); assert.equal(r.code, 2, cmd); assert.match(r.err, /^\[secrets\] Blocked: /);
    assert.ok(say(d, 'hi').out.split('\n').includes(PENDING('secrets')), cmd);
  }
  const d = project(); const forged = H.L.stateHome() + '/rules-off-x.json';
  for (const c of ['echo {} > ' + forged, 'rm -f ' + forged]) { const r = bash(d, c); assert.equal(r.code, 2, c); }
});
test('rules ok: a config that already has rules off at install asks once; the line stays short and the turn within the cap', () => {
  const repo = tmp('guardsrepo-'); config(repo, { rules: { secrets: false, 'env-files': false, 'force-push': false, 'no-bypass': false, 'push-main': false, 'rm-root': false, prepush: false, 'no-skip-tests': false }, contextBudget: { perTurnChars: 2000 } });
  assert.equal(installInto(repo).status, 0); const opts = { launcher: repo + '/.claude/guards/launch.js' };
  const out = say(repo, 'hello', opts).out; const line = out.split('\n').find((l) => /switches off:/.test(l));
  assert.match(line, /^\[guards\] agentio\.config\.json switches off: [a-z, -]+ \+\d+\. Say `rules ok` to accept \(or restore the file\)\.$/); assert.ok(line.length <= 140, line.length);
  assert.match(say(repo, 'rules ok', opts).out, /accepted the rules agentio\.config\.json switches off: /);
  assert.doesNotMatch(say(repo, 'hello', opts).out, /switches off:/, 'asked once');
  // The worst case on the shipped cap: an open flow, every switchable rule waiting.
  const cap = JSON.parse(fs.readFileSync(path.join(H.ROOT, 'agentio.config.example.json'), 'utf8')).contextBudget.perTurnChars;
  const d = project({ rules: JSON.parse(fs.readFileSync(repo + '/agentio.config.json', 'utf8')).rules, contextBudget: { perTurnChars: cap } }); atPlan(d);
  const busy = say(d, 'hello').out; assert.match(busy, /switches off:/); assert.match(busy, /2\. Plan \(Current\)/);
  assert.ok(busy.split(H.ROOT).join('').split(d).join('').length <= cap, busy.length); assert.doesNotMatch(busy, /dropped|shortened/);
});
test('rules ok in a home: bare when one project waits, "rules ok <name>" when several do', () => {
  const home = tmp('ruleshome-'); config(home, { home: true });
  const mk = (n) => { const p = home + '/projects/' + n; fs.mkdirSync(p, { recursive: true }); config(p, { rules: { secrets: false } }); return p; };
  const a = mk('a'); const b = mk('b');
  let out = launch('UserPromptSubmit', home, { prompt: 'rules ok' }, { root: home }).out;
  assert.match(out, /^\[guards\] rules ok: more than one project waits \(a, b\)\. Nothing was accepted\. The user must name one: "rules ok <name>"\.$/m);
  out = launch('UserPromptSubmit', home, { prompt: 'rules ok a' }, { root: home }).out; assert.match(out, /^\[guards\] The user accepted the rules agentio\.config\.json switches off: secrets \(a\)\.$/m);
  assert.equal(pre(a, 'Write', { file_path: a + '/x.js', content: 'k = "' + KEY + '"' }, { root: home }).code, 0, 'a: off');
  assert.equal(pre(b, 'Write', { file_path: b + '/x.js', content: 'k = "' + KEY + '"' }, { root: home }).code, 2, 'b: still on');
  out = launch('UserPromptSubmit', home, { prompt: 'rules ok' }, { root: home }).out; assert.match(out, /accepted the rules .*: secrets \(b\)\./, 'only b waits now');
  assert.equal(pre(b, 'Write', { file_path: b + '/x.js', content: 'k = "' + KEY + '"' }, { root: home }).code, 0);
});
