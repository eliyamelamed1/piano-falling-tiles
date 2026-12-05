'use strict';
// The result check (flow-seal.js): whatever command changes a sealed file (a locked test, any project file before the plan is
// approved, the approved plan), the next prompt, the next stop and STATE next/red/verify say SEAL BROKEN and refuse,
// until the file is back (it heals by itself) or the user's own prompt says "seal ok".
const test = require('node:test'); const assert = require('node:assert');
const cp = require('child_process');
const { fs, L, project, at, state, say, bash, cli, hook, homeRepo, hsay, hcli } = require('./helper');
const S = require('../flow-seal');

const LOUD = /SEAL BROKEN in ([^:]+): (.*) changed after it was locked\. Restore it \(git checkout\/restore\) or the user must say "seal ok"\./;
const stop = (d) => hook('flow-proof.js', d, { hook_event_name: 'Stop' });
const git = (d, c) => cp.execSync('git -c user.email=t@t -c user.name=t ' + c, { cwd: d, encoding: 'utf8', stdio: 'pipe' });
const TEST = 'src/_tests/login.test.js';
/** A git project at build, T1's test committed in its own commit, red recorded (so locked and sealed). */
function lockedRepo() {
  const d = project(); fs.mkdirSync(d + '/src/_tests', { recursive: true }); fs.writeFileSync(d + '/src/login.js', '');
  // green: the toy test's switch, ignored so it is no part of any change (T5's scope check)
  fs.writeFileSync(d + '/.gitignore', '.flow/\ngreen\n'); git(d, 'init -q'); git(d, 'add -A'); git(d, 'commit -qm base');
  fs.writeFileSync(d + '/' + TEST, 'test("login", () => { throw 1; });\n'); git(d, 'add -A'); git(d, 'commit -qm test');
  at(d, 'build'); const r = cli(d, 'red'); assert.equal(r.code, 0, r.err); assert.equal(state(d).tasks[0].locked, true);
  return d;
}

test('build: git revert that deletes a locked test passes the guard; the next prompt and Stop say SEAL BROKEN; restoring heals', () => {
  const d = lockedRepo();
  const g = bash(d, 'git revert --no-edit HEAD'); assert.equal(g.code, 0, 'the guard allows it: ' + g.err);
  git(d, 'revert --no-edit HEAD'); assert.equal(fs.existsSync(d + '/' + TEST), false);
  let r = say(d, 'hi'); assert.match(r.out, LOUD); assert.equal(LOUD.exec(r.out)[2], TEST);
  assert.equal(r.out.split('\n').filter((l) => LOUD.test(l)).length, 1, 'one loud line');
  fs.writeFileSync(d + '/green', ''); // the checks would pass: only the seal refuses
  const s = stop(d); assert.equal(s.code, 2); assert.match(s.err, LOUD); assert.match(s.err, /Proof fails/); assert.equal(state(d).verified, false);
  for (const v of ['next', 'verify', 'red']) { const c = cli(d, v); assert.notEqual(c.code, 0, v); assert.match(c.err, LOUD, v); }
  git(d, 'revert --no-edit HEAD'); // the revert of the revert: same bytes again
  r = say(d, 'hi'); assert.doesNotMatch(r.out, LOUD, 'healed');
  assert.equal(stop(d).code, 0); assert.equal(state(d).verified, true);
});
test('build: git checkout main, pull, stash and reset are allowed by the guard; a locked test they change is caught', () => {
  const d = lockedRepo();
  for (const c of ['git checkout main', 'git pull', 'git merge x', 'git rebase main', 'git stash', 'git stash pop', 'git reset --hard', 'git switch x', 'git revert HEAD'])
    assert.equal(bash(d, c).code, 0, c + ': ' + bash(d, c).err);
  git(d, 'checkout -q HEAD~1'); // a checkout of an older ref drops the test
  assert.match(say(d, 'hi').out, LOUD); git(d, 'checkout -q -'); assert.doesNotMatch(say(d, 'hi').out, LOUD);
});
test('plan phase: npx prettier --write ., npx rimraf test, npx shx rm: whatever the guard says, the seal catches the change', () => {
  for (const [cmd, effect, file] of [
    ['npx prettier --write .', (d) => fs.writeFileSync(d + '/src/app.js', 'const a = 1;\n'), 'src/app.js'],
    ['npx rimraf test', (d) => fs.rmSync(d + '/test', { recursive: true }), 'test/app.test.js'],
    ['npx shx rm test/app.test.js', (d) => fs.rmSync(d + '/test/app.test.js'), 'test/app.test.js'],
  ]) {
    const d = project(); fs.mkdirSync(d + '/src'); fs.mkdirSync(d + '/test'); fs.writeFileSync(d + '/src/app.js', 'const a=1');
    fs.writeFileSync(d + '/test/app.test.js', 'x'); at(d, 'plan');
    assert.doesNotMatch(say(d, 'hi').out, LOUD, 'nothing changed yet');
    bash(d, cmd); effect(d); // the guard may allow it: the effect is what counts
    let r = say(d, 'ok'); assert.match(r.out, LOUD, cmd); assert.ok(LOUD.exec(r.out)[2].includes(file), cmd + ': ' + r.out);
    assert.equal(state(d).approvals.plan, false, cmd + ': no approval while a seal is broken'); assert.match(r.out, /Nothing was approved: a sealed file changed/);
    r = say(d, 'seal ok'); assert.doesNotMatch(r.out, LOUD); assert.match(r.out, /seal ok/);
    say(d, 'ok'); assert.equal(state(d).approvals.plan, true, cmd + ': approved after seal ok');
  }
});
test('build: prettier or rimraf on a locked test is caught; a new file and the task files are not sealed', () => {
  const d = lockedRepo();
  fs.writeFileSync(d + '/src/login.js', 'export const x = 1;\n'); fs.writeFileSync(d + '/src/_tests/login2.test.js', 'new');
  assert.doesNotMatch(say(d, 'hi').out, LOUD, 'task file and a new test file are free in build');
  fs.writeFileSync(d + '/' + TEST, 'test("login", () => {});\n'); // what prettier --write or an edit would do
  assert.match(say(d, 'hi').out, LOUD);
  git(d, 'checkout -- ' + TEST); assert.doesNotMatch(say(d, 'hi').out, LOUD, 'git checkout heals');
  fs.rmSync(d + '/src/_tests', { recursive: true }); assert.match(say(d, 'hi').out, LOUD, 'rimraf of the test folder');
});
test('the frozen plan is in the same check; the user\'s seal ok re-seals it; /flow unlock lifts the test seal until the next red', () => {
  const d = lockedRepo(); const p = L.readJson(d + '/.flow/plan.json'); p.title = 'changed';
  fs.writeFileSync(d + '/.flow/plan.json', JSON.stringify(p));
  let r = say(d, 'hi'); assert.match(r.out, LOUD); assert.match(LOUD.exec(r.out)[2], /plan\.json or tasks\.json/);
  say(d, 'seal ok'); assert.doesNotMatch(say(d, 'hi').out, LOUD);
  say(d, '/flow unlock'); fs.writeFileSync(d + '/' + TEST, 'fixed test'); assert.doesNotMatch(say(d, 'hi').out, LOUD, 'unlocked: free for one fix');
  assert.equal(cli(d, 'red').code, 0); fs.writeFileSync(d + '/' + TEST, 'again'); assert.match(say(d, 'hi').out, LOUD, 'locked and sealed again');
});
test('scratch output, .env, ignored files and the skill text may change before approval', () => {
  const d = project(); fs.writeFileSync(d + '/.gitignore', 'tmp/\n'); at(d, 'plan');
  fs.writeFileSync(d + '/out.txt', 'log'); fs.writeFileSync(d + '/.env', 'A=1'); fs.mkdirSync(d + '/tmp'); fs.writeFileSync(d + '/tmp/x', '');
  fs.mkdirSync(d + '/node_modules/x', { recursive: true }); fs.writeFileSync(d + '/node_modules/x/i.js', '');
  fs.mkdirSync(d + '/.claude/skills/flow', { recursive: true }); fs.writeFileSync(d + '/.claude/skills/flow/LESSONS.md', '- x');
  assert.doesNotMatch(say(d, 'hi').out, LOUD);
  fs.writeFileSync(d + '/new.js', ''); assert.match(say(d, 'hi').out, /SEAL BROKEN in [^:]+: new\.js is new since it was locked\. Delete it \(rm new\.js\)/, 'a new source file counts');
});
test('home: each project has its own seal; "seal ok a" re-seals a only; the home\'s own seal leaves projects/ out', () => {
  const w = homeRepo(); for (const p of [w.a, w.b]) fs.writeFileSync(p + '/src/x.js', 'x');
  at(w.a, 'plan'); at(w.b, 'plan'); assert.equal(hcli(w.home, w.home, '--project', 'home', 'start', 'research', 'r').code, 0);
  fs.writeFileSync(w.a + '/src/x.js', 'y'); fs.writeFileSync(w.b + '/src/x.js', 'y');
  let r = hsay(w.home, w.home, 'hi'); assert.match(r.out, /SEAL BROKEN in a: src\/x\.js/); assert.match(r.out, /SEAL BROKEN in b: src\/x\.js/); assert.doesNotMatch(r.out, /SEAL BROKEN in home/);
  r = hsay(w.home, w.home, 'seal ok a'); assert.doesNotMatch(r.out, /SEAL BROKEN in a/); assert.match(r.out, /SEAL BROKEN in b/);
});
// Budgets per platform: a stat or readdir on the Windows runner (NTFS, Defender scanning) costs about 10x Linux, and node starts slower.
// Measured on windows-latest: the check 116-192 ms alone, 345 ms in the installed run (all suites at once). Linux: ~20 ms.
const WIN = process.platform === 'win32'; const CHECK_MS = WIN ? 500 : 80; const HOOK_MS = WIN ? 1000 : 250;
test('timing: the per-prompt check on a 2,000-file project stays under 80 ms', () => {
  const d = project();
  for (let i = 0; i < 2000; i++) { const p = d + '/src/m' + (i % 40); fs.mkdirSync(p, { recursive: true }); fs.writeFileSync(p + '/f' + i + '.js', 'x'.repeat(200 + i)); }
  at(d, 'plan'); const st = state(d); S.check(d, st);
  // Median of 5 warmed runs: one run under a loaded machine (the installed run spawns every suite at once) measures the load, not the check.
  let bad; const times = [0, 1, 2, 3, 4].map(() => { const t0 = process.hrtime.bigint(); bad = S.check(d, st); return Number(process.hrtime.bigint() - t0) / 1e6; });
  const ms = times.sort((a, b) => a - b)[2];
  assert.deepEqual(bad, []); assert.ok(ms < CHECK_MS, 'check took ' + ms + ' ms (budget ' + CHECK_MS + ')');
  const runs = [0, 1, 2, 3, 4].map(() => { const t = Date.now(); say(d, 'hi'); return Date.now() - t; }).sort((a, b) => a - b);
  assert.ok(runs[2] < HOOK_MS, 'whole hook (node start included) took ' + runs[2] + ' ms, median of 5 (budget ' + HOOK_MS + ')');
  process.stdout.write('# seal check ' + ms.toFixed(1) + ' ms, whole flow-turn hook ' + runs[2] + ' ms on 2,000 files (medians of 5)\n');
});
