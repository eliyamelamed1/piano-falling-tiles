'use strict';
// install.js: kit into a repo, the cloud, or a chat. Every test gets its own HOME and its own repo.
const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path'); const cp = require('child_process');
const ROOT = path.resolve(__dirname, '..');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p)).replace(/\\/g, '/');
function world() {
  const home = tmp('agentiohome-'), repo = tmp('agentiorepo-');
  const env = Object.assign({}, process.env, { HOME: home, USERPROFILE: home }); delete env.FLOW_HOOK; delete env.CLAUDE_PROJECT_DIR;
  const run = (...a) => cp.spawnSync(process.execPath, [path.join(ROOT, 'install.js'), ...a], { encoding: 'utf8', env });
  return { home, repo, env, run };
}
const read = (f) => fs.readFileSync(f, 'utf8');
const json = (f) => JSON.parse(read(f));
const OURS = /[\\/]hooks[\\/]flow-(turn|guard|proof)\.js|[\\/]guards[\\/]launch\.js/;
const handlers = (s, ev) => ((s.hooks || {})[ev] || []).flatMap((g) => g.hooks || []);
const ourCount = (s) => ['UserPromptSubmit', 'PreToolUse', 'Stop'].reduce((n, ev) => n + handlers(s, ev).filter((h) => OURS.test(h.command)).length, 0);
const MINE = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }], PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node workflow-guard.js' }, { type: 'command', command: 'node mine.js' }] }] }, model: 'x' };

test('Install twice: the repo keeps its own hooks, ours are added once, a second run changes nothing', () => {
  const w = world(); fs.mkdirSync(w.repo + '/.claude'); fs.writeFileSync(w.repo + '/.claude/settings.json', JSON.stringify(MINE, null, 2));
  let r = w.run(w.repo); assert.equal(r.status, 0, r.stderr + r.stdout);
  const s = json(w.repo + '/.claude/settings.json');
  assert.equal(s.model, 'x'); assert.equal(ourCount(s), 3);
  assert.equal(handlers(s, 'Stop').length, 2); assert.equal(handlers(s, 'Stop')[0].command, 'echo mine');
  assert.deepEqual(s.hooks.PreToolUse[0], MINE.hooks.PreToolUse[0]); // the shared group is untouched
  assert.equal(s.hooks.PreToolUse.length, 2);
  const pre = s.hooks.PreToolUse.find((g) => (g.hooks || []).some((h) => OURS.test(h.command)));
  assert.equal(pre.matcher, 'Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell'); assert.equal(pre.hooks[0].timeout, 300); assert.equal(pre.hooks[0].onFailure, 'block');
  assert.equal(handlers(s, 'Stop').find((h) => OURS.test(h.command)).timeout, 900);
  assert.equal(handlers(s, 'UserPromptSubmit')[0].command, 'node "${CLAUDE_PROJECT_DIR}/.claude/guards/launch.js" UserPromptSubmit');
  assert.ok(fs.existsSync(w.repo + '/.claude/settings.json.before-agentio'));
  assert.deepEqual(json(w.repo + '/.claude/settings.json.before-agentio'), MINE);
  const bytes = read(w.repo + '/.claude/settings.json'); const backup = read(w.repo + '/.claude/settings.json.before-agentio');
  r = w.run(w.repo); assert.equal(r.status, 0);
  assert.equal(read(w.repo + '/.claude/settings.json'), bytes); assert.equal(read(w.repo + '/.claude/settings.json.before-agentio'), backup);
});
test('Install into a repo without settings.json creates it, and copies hooks, skill and vendor', () => {
  const w = world(); assert.equal(w.run(w.repo).status, 0);
  for (const f of ['.claude/hooks/flow-turn.js', '.claude/hooks/flow-lib.js', '.claude/hooks/flow-state.js', '.claude/hooks/agentio-user-hooks.js', '.claude/skills/flow/SKILL.md', '.claude/skills/flow/build-page.js', '.claude/skills/flow/page-template.html', '.claude/skills/flow/vendor/mattpocock/LICENSE', 'agentio.config.json'])
    assert.ok(fs.existsSync(w.repo + '/' + f), f);
  assert.equal(fs.existsSync(w.repo + '/.claude/hooks/test'), false); assert.equal(fs.existsSync(w.repo + '/.claude/skills/flow/test'), false);
  assert.equal(ourCount(json(w.repo + '/.claude/settings.json')), 3);
  assert.equal(fs.existsSync(w.home + '/.claude/hooks'), false, 'nothing goes to ~/.claude');
});
test('A broken settings.json is refused before anything is copied', () => {
  for (const bad of ['{oops', 'null', '{"hooks":{"Stop":{}}}']) {
    const w = world(); fs.mkdirSync(w.repo + '/.claude'); fs.writeFileSync(w.repo + '/.claude/settings.json', bad);
    assert.equal(w.run(w.repo).status, 1, bad);
    assert.equal(fs.existsSync(w.repo + '/.claude/hooks'), false, 'hooks not copied for ' + bad); assert.equal(fs.existsSync(w.repo + '/.claude/skills'), false);
    assert.equal(fs.existsSync(w.repo + '/agentio.config.json'), false); assert.equal(read(w.repo + '/.claude/settings.json'), bad);
  }
});
test('The config is created once and never overwritten; LESSONS.md is kept', () => {
  const w = world(); assert.equal(w.run(w.repo).status, 0);
  const c = json(w.repo + '/agentio.config.json');
  for (const k of ['commands', 'paths', 'branches', 'language', 'tracker', 'contextBudget', '_help']) assert.ok(k in c, k);
  for (const k of ['test', 'typecheck', 'lint', 'testFile']) assert.ok(k in c.commands, k);
  assert.equal(c.tracker, null);
  fs.writeFileSync(w.repo + '/agentio.config.json', '{"mine":true}\n'); fs.writeFileSync(w.repo + '/.claude/skills/flow/LESSONS.md', 'my lesson\n');
  fs.writeFileSync(w.repo + '/.claude/skills/flow/SKILL.md', 'stale\n');
  assert.equal(w.run(w.repo).status, 0);
  assert.equal(read(w.repo + '/agentio.config.json'), '{"mine":true}\n'); assert.equal(read(w.repo + '/.claude/skills/flow/LESSONS.md'), 'my lesson\n');
  assert.notEqual(read(w.repo + '/.claude/skills/flow/SKILL.md'), 'stale\n', 'other skill files update in place');
});
test('Old ~/.claude flow hooks are removed so nothing fires twice; other user hooks stay', () => {
  const w = world(); fs.mkdirSync(w.home + '/.claude');
  const H = w.home + '/.claude/hooks';
  const user = { model: 'u', hooks: {
    UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'node "' + H + '/flow-turn.js"', timeout: 15 }] }],
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node "' + H + '/flow-guard.js"' }, { type: 'command', command: 'node keep.js' }] }],
    Stop: [{ hooks: [{ type: 'command', command: 'node "' + H + '/flow-proof.js"' }] }, { hooks: [{ type: 'command', command: 'echo user' }] }] } };
  fs.writeFileSync(w.home + '/.claude/settings.json', JSON.stringify(user)); fs.mkdirSync(H); fs.writeFileSync(H + '/flow-turn.js', '// old');
  const r = w.run(w.repo); assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /old/i);
  const s = json(w.home + '/.claude/settings.json');
  assert.equal(ourCount(s), 0); assert.equal(s.model, 'u');
  assert.deepEqual(s.hooks.PreToolUse, [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node keep.js' }] }]);
  assert.deepEqual(s.hooks.Stop, [{ hooks: [{ type: 'command', command: 'echo user' }] }]); assert.equal(s.hooks.UserPromptSubmit, undefined);
  assert.ok(fs.existsSync(H + '/flow-turn.js'), 'old files stay');
});
test('A user settings.json with no old hooks is left byte-for-byte alone', () => {
  const w = world(); fs.mkdirSync(w.home + '/.claude'); fs.writeFileSync(w.home + '/.claude/settings.json', '{"a":1}');
  assert.equal(w.run(w.repo).status, 0); assert.equal(read(w.home + '/.claude/settings.json'), '{"a":1}');
});
test('--cloud: no hooks in the repo settings, a setup script, and the user hooks are added once by the script', () => {
  const w = world(); fs.mkdirSync(w.repo + '/.claude'); fs.writeFileSync(w.repo + '/.claude/settings.json', JSON.stringify({ model: 'x' }));
  const r = w.run('--cloud', w.repo); assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /agentio-cloud-setup\.sh/);
  assert.equal(ourCount(json(w.repo + '/.claude/settings.json')), 0); assert.equal(json(w.repo + '/.claude/settings.json').model, 'x');
  const sh = w.repo + '/.claude/agentio-cloud-setup.sh'; assert.ok(fs.existsSync(sh));
  assert.match(read(sh), /agentio-user-hooks\.js/);
  for (const f of ['.claude/hooks/flow-turn.js', '.claude/skills/flow/SKILL.md', 'agentio.config.json']) assert.ok(fs.existsSync(w.repo + '/' + f), f);
  const hooksJs = w.repo + '/.claude/hooks/agentio-user-hooks.js';
  const go = () => cp.spawnSync(process.execPath, [hooksJs], { encoding: 'utf8', env: w.env, cwd: tmp('elsewhere-') });
  assert.equal(go().status, 0);
  const s = json(w.home + '/.claude/settings.json'); assert.equal(ourCount(s), 3);
  const cmd = handlers(s, 'UserPromptSubmit')[0].command; assert.ok(cmd.includes(w.repo + '/.claude/guards/launch.js'), cmd); assert.ok(!cmd.includes('CLAUDE_PROJECT_DIR'));
  const bytes = read(w.home + '/.claude/settings.json'); assert.equal(go().status, 0); assert.equal(read(w.home + '/.claude/settings.json'), bytes);
  // the shell script itself runs on Linux/macOS and does the same
  if (process.platform !== 'win32') {
    const w2 = world(); assert.equal(w2.run('--cloud', w2.repo).status, 0);
    const b = cp.spawnSync('sh', [w2.repo + '/.claude/agentio-cloud-setup.sh'], { encoding: 'utf8', env: w2.env, cwd: tmp('elsewhere-') });
    assert.equal(b.status, 0, b.stderr); assert.equal(ourCount(json(w2.home + '/.claude/settings.json')), 3);
  }
});
test('--cloud twice leaves the repo settings without our hooks', () => {
  const w = world(); assert.equal(w.run('--cloud', w.repo).status, 0); assert.equal(w.run('--cloud', w.repo).status, 0);
  assert.equal(fs.existsSync(w.repo + '/.claude/settings.json') ? ourCount(json(w.repo + '/.claude/settings.json')) : 0, 0);
});
test('--remove takes out only our handlers; the repo keeps its own exactly', () => {
  const w = world(); fs.mkdirSync(w.repo + '/.claude'); fs.writeFileSync(w.repo + '/.claude/settings.json', JSON.stringify(MINE, null, 2));
  assert.equal(w.run(w.repo).status, 0); const r = w.run('--remove', w.repo); assert.equal(r.status, 0, r.stderr);
  const s = json(w.repo + '/.claude/settings.json'); assert.equal(ourCount(s), 0); assert.deepEqual(s, MINE);
  assert.ok(fs.existsSync(w.repo + '/.claude/hooks/flow-turn.js'), 'files stay');
});
test('--print shows the hooks block; no args and --help show usage', () => {
  const w = world(); const p = w.run('--print'); assert.equal(p.status, 0);
  const b = JSON.parse(p.stdout); assert.equal(b.hooks.Stop[0].hooks[0].timeout, 900); assert.match(b.hooks.PreToolUse[0].hooks[0].command, /CLAUDE_PROJECT_DIR.*guards\/launch\.js" PreToolUse$/);
  for (const a of [[], ['--help']]) { const r = w.run(...a); assert.equal(r.status, 0); assert.match(r.stdout, /--cloud/); assert.match(r.stdout, /--chat/); assert.match(r.stdout, /--remove/); }
});
test('A missing repo path is an error, not a silent install in the current folder', () => {
  const w = world(); const r = w.run(w.repo + '/nope'); assert.equal(r.status, 1); assert.equal(fs.existsSync(w.repo + '/nope'), false);
});

const { readZip } = require('./zip-reader');
test('--chat builds a valid .skill ZIP with flow-chat/ and the project rules template, plus a loose copy', () => {
  const w = world(); const out = tmp('agentiochat-'); const r = w.run('--chat', out); assert.equal(r.status, 0, r.stderr);
  const file = out + '/flow-chat.skill'; assert.ok(fs.existsSync(file)); assert.ok(fs.existsSync(out + '/PROJECT-RULES.template.md'));
  const z = readZip(fs.readFileSync(file)); const names = Object.keys(z);
  assert.ok(names.every((n) => n.startsWith('flow-chat/') && !n.includes('\\')), names.join());
  for (const n of ['flow-chat/SKILL.md', 'flow-chat/PROJECT-RULES.template.md', 'flow-chat/build-page.js', 'flow-chat/checklists.md', 'flow-chat/pages.md', 'flow-chat/page-template.html']) assert.ok(names.includes(n), n);
  assert.deepEqual(z['flow-chat/SKILL.md'], fs.readFileSync(path.join(ROOT, 'workflow/skills/flow-chat/SKILL.md')));
  assert.deepEqual(z['flow-chat/PROJECT-RULES.template.md'], fs.readFileSync(out + '/PROJECT-RULES.template.md'));
  const t = read(out + '/PROJECT-RULES.template.md'); assert.ok(t.split('\n').length < 40, 'under 40 lines'); assert.match(t, /desktop/i); assert.match(t, /approve/i);
});

// ---- the installed copy works ---------------------------------------------------------------------------
test('after a repo install the hooks work from the repo copy', () => {
  const w = world(); assert.equal(w.run(w.repo).status, 0);
  const env = Object.assign({}, w.env, { CLAUDE_PROJECT_DIR: w.repo });
  const H = w.repo + '/.claude/hooks';
  const hook = (name, input) => cp.spawnSync(process.execPath, [H + '/' + name], { input: JSON.stringify(Object.assign({ cwd: w.repo }, input)), encoding: 'utf8', env, cwd: w.repo });
  const st = cp.spawnSync(process.execPath, [H + '/flow-state.js', 'start', 'bug', 'x'], { cwd: w.repo, encoding: 'utf8', env });
  assert.equal(st.status, 0, st.stderr + st.stdout);
  const turn = hook('flow-turn.js', { hook_event_name: 'UserPromptSubmit', session_id: 'test-session', prompt: 'go' });
  assert.equal(turn.status, 0, turn.stderr);
  const m = turn.stdout.match(/STATE = node "([^"]+)" · PAGE = node "([^"]+)"/); assert.ok(m, turn.stdout);
  assert.ok(fs.existsSync(m[1]), m[1]); assert.ok(fs.existsSync(m[2]), m[2]);
  assert.ok(m[2].startsWith(w.repo + '/.claude/skills/flow/'), m[2]);
  const edit = (f) => hook('flow-guard.js', { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: f } });
  for (const f of ['.claude/hooks/flow-guard.js', '.claude/settings.json', 'agentio.config.json']) assert.equal(edit(w.repo + '/' + f).status, 2, f);
  assert.equal(edit(w.repo + '/.claude/skills/flow/SKILL.md').status, 0);
  const sh = hook('flow-guard.js', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'echo x > .claude/settings.json' } });
  assert.equal(sh.status, 2, sh.stderr);
});
test('The settings backup: a user repo keeps its first original once; the kit\'s own folder (settings.json in git) gets none', () => {
  const U = require(path.join(__dirname, '..', 'workflow', 'hooks', 'agentio-user-hooks.js'));
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bak-')); const f = d + '/settings.json'; fs.writeFileSync(f, '{}');
  assert.equal(U.save(f, { a: 1 }, '{}', true), true); assert.equal(fs.existsSync(f + '.before-agentio'), false, 'no backup when asked');
  assert.equal(U.save(f, { a: 2 }, fs.readFileSync(f, 'utf8')), true); assert.equal(fs.existsSync(f + '.before-agentio'), true, 'a user repo keeps one');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'install', 'settings.js'), 'utf8'), /U\.save\(rs\.file, rs\.s, rs\.raw, kitItself\)/);
});
