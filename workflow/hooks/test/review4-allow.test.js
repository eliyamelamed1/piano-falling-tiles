'use strict';
// Fourth review, part 2: false blocks. The kit must stay usable day to day. Flow open in projects/a at build with T1 red,
// cwd projects/a, unless the test says otherwise. A wrong block is checked by its reason too.
const test = require('node:test'); const assert = require('node:assert');
const path = require('path');
const { fs, at, state, setState, homeRepo, hbash, hhook, HOME } = require('./helper');

function world() {
  const w = homeRepo(); const h = w.home;
  for (const f of ['install.js', 'workflow/hooks/agentio-user-hooks.js', '.claude/hooks/flow-guard.js', '.claude/settings.json']) {
    fs.mkdirSync(path.dirname(h + '/' + f), { recursive: true }); fs.writeFileSync(h + '/' + f, '');
  }
  at(w.a, 'build'); const s = state(w.a); s.tasks[0].redSeen = true; s.tasks[0].locked = true; setState(w.a, { tasks: s.tasks });
  for (const d of ['src', 'node_modules/x', 'dist', 'build', '.cache', 'coverage', 'tmpdata']) fs.mkdirSync(w.a + '/' + d, { recursive: true });
  fs.writeFileSync(w.a + '/.env.example', 'A=1'); fs.writeFileSync(w.a + '/.gitignore', 'tmpdata/\n*.local\n');
  return w;
}
const allowed = (r, c) => assert.equal(r.code, 0, c + ': expected allowed\n' + r.err);
const blocked = (r, why, c) => { assert.equal(r.code, 2, c + ': expected a block\n' + r.err); assert.match(r.err, why, c); };

test('B: everyday commands stay allowed in the build phase', () => {
  const w = world();
  const everyday = ['git push', 'git push origin HEAD', 'git fetch', 'git pull', 'git pull --rebase', 'git merge x', 'git checkout main', 'git switch x', 'cp .env.example .env',
    'rm -rf node_modules', 'rm -rf dist', 'rm -rf build', 'rm -rf .cache', 'rm -rf coverage', 'rm -rf tmpdata', 'rm -f settings.local', 'npm ci', 'npm install', 'npm i', 'pnpm install', 'yarn install', 'yarn',
    'npm test | tee log.txt', 'npm test > log.txt', 'npm test', 'npx vitest', 'npx vitest run', 'node -e "console.log(1)"', 'python -c "print(1)"', 'git status', 'git add -A', 'git commit -m x',
    'git checkout -b feat/x', 'mkdir -p src/x', 'export X=1 && echo $X', 'OUT=dist; mkdir $OUT', 'make', 'make test', 'docker compose up', 'docker compose up -d', 'echo x > src/login.js'];
  for (const c of everyday) allowed(hbash(w.home, w.a, c), c);
});
test('B: a new package still goes through the task rules for package.json; sources of cp are reads', () => {
  const w = world();
  blocked(hbash(w.home, w.a, 'npm install left-pad'), /package\.json is not in task T1/, 'new package');
  blocked(hbash(w.home, w.a, 'cp .env.example src/other.js'), /src\/other\.js is not in task T1/, 'cp target');
  allowed(hbash(w.home, w.a, 'cp src/other.js /tmp/copy.js'), 'cp source is a read');
  // Forward slashes, as an agent must write a path in the Bash tool: on Windows that is Git Bash, which turns an unquoted
  // D:\a\_temp\cpout-X into the project file D:a_tempcpout-X (the guard rightly blocks that). The raw os.tmpdir() form was a Linux-only assumption.
  const out = fs.mkdtempSync(require('os').tmpdir() + '/cpout-').replace(/\\/g, '/'); allowed(hbash(w.home, w.a, 'cp -t ' + out + ' src/other.js'), 'cp -t');
  blocked(hbash(w.home, w.a, 'rm -rf src'), /folder/, 'src holds task files');
  blocked(hbash(w.home, w.a, 'npm test | tee src/other.js'), /src\/other\.js is not in task T1/, 'tee like >');
});
test('B: git in a locked phase blocks only what changes tracked files, and says so; push and fetch always pass', () => {
  const w = world(); at(w.b, 'plan');
  for (const c of ['git push', 'git fetch --all', 'git checkout -b x', 'git status']) allowed(hbash(w.home, w.b, c), 'b at plan: ' + c);
  for (const c of ['git pull', 'git merge x', 'git checkout main', 'git switch x', 'git stash pop', 'git reset --hard', 'git restore .']) {
    const r = hbash(w.home, w.b, c); blocked(r, /tracked files|plan is not approved/, 'b at plan: ' + c); assert.doesNotMatch(r.err, /\bkit\b/, 'project block must not talk about the kit: ' + c);
  }
  const s = state(w.a); setState(w.a, { phase: 'tests', tasks: s.tasks });
  blocked(hbash(w.home, w.a, 'git pull'), /tracked files/, 'tests phase');
  allowed(hbash(w.home, w.a, 'git push'), 'tests phase push');
});
test('B: from the home, git acts on the home repo: kit-changing git is blocked with a clear reason, the rest passes', () => {
  const w = world(); const h = w.home;
  for (const c of ['git push', 'git fetch', 'git status', 'git checkout -b x', 'git clone https://x/c.git projects/c', 'git add -A && git commit -m x']) allowed(hbash(h, h, c), 'home: ' + c);
  for (const c of ['git pull', 'git merge x', 'git checkout main', 'git reset --hard', 'git restore .', 'git stash', 'git clean -fdx'])
    blocked(hbash(h, h, c), /would change the kit while a flow is open.*finish or `\/flow off` first/, 'home: ' + c);
  blocked(hbash(h, h, 'git clone https://x/a.git projects/a'), /holds|folder|not in task/, 'clone over the open project a');
});

// A backslash has two readings (flow-walk). The Bash tool runs bash on every OS (Git Bash on Windows): its reading is the write, for
// scope, folders, locked tests and the written record. The Windows reading is extra and can only block. PowerShell is the other way round.
test('backslash readings: the Bash tool is read as bash on every OS; the Windows reading only adds blocks', () => {
  const w = world();
  const run = (tool, command) => hhook('flow-guard.js', w.home, w.a, { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { command } });
  // Git Bash drops the backslash: \src is src, src\login.js is the file srclogin.js.
  for (const [c, why] of [['rm -rf \\src', /folder/], ['rm -rf \\src/_tests', /locked|folder/], ['echo x > \\src/other.js', /src\/other\.js is not in task T1/], ['echo x > src\\login.js', /srclogin\.js is not in task T1/]])
    assert.match(run('Bash', c).err, why, 'Bash: ' + c);
  // The Windows reading still protects: a locked test named with backslashes, the state folder.
  assert.match(run('Bash', 'echo x > src\\_tests\\login.test.js').err, /is locked: it already ran red for T1/);
  assert.match(run('Bash', 'echo {} > ' + HOME.replace(/\//g, '\\') + '\\.claude\\flow-state\\x.json').err, /written by the hooks only/);
  // PowerShell has no backslash escape: src\login.js is src/login.js, in T1; the bash reading can still only block (the state folder).
  assert.equal(run('PowerShell', 'echo x > src\\login.js').code, 0, run('PowerShell', 'echo x > src\\login.js').err);
  assert.match(run('PowerShell', 'echo {} > ~/.claude/flow-st\\ate/x.json').err, /written by the hooks only/);
  assert.match(run('PowerShell', 'rm -rf src\\_tests').err, /locked|folder/);
});
test('backslash readings: inside a nested interpreter both readings count in full; a command without a known tool is still read', () => {
  const w = world();
  const run = (tool, command) => hhook('flow-guard.js', w.home, w.a, Object.assign({ hook_event_name: 'PreToolUse', tool_input: { command } }, tool === undefined ? {} : { tool_name: tool }));
  // The tool's shell is not the one that reads these paths: bash inside PowerShell, PowerShell or cmd inside bash.
  const nestedWrites = [['PowerShell', "bash -c 'echo x > \\src/other.js'"], ['PowerShell', "sh -c 'echo x > \\src/other.js'"], ['PowerShell', "bash -c 'rm -f \\src/logout.js'"],
    ['PowerShell', "bash -c 'echo x > \\package.json'"], ['PowerShell', "bash -c 'rm -rf \\dist\\..\\src'"],
    ['Bash', "powershell -c 'echo x > src/log\\in.js'"], ['Bash', "pwsh -Command 'echo x > src/log\\in.js'"], ['Bash', 'cmd /c "echo x > src/log\\in.js"']];
  for (const [tool, c] of nestedWrites) assert.equal(run(tool, c).code, 2, tool + ': ' + c);
  for (const tool of [undefined, '', 'Shell']) assert.equal(run(tool, 'echo x > src/other.js').code, 2, 'tool ' + JSON.stringify(tool));
  assert.equal(run('Bash', "bash -c 'echo x > src/login.js'").code, 0, 'a nested write in scope stays allowed');
  // T1 owns src/**: bash reads src/x....package.json (in scope), PowerShell reads package.json (out of scope); the latter must count.
  const s = state(w.a); s.tasks[0].files = ['src/**']; setState(w.a, { tasks: s.tasks });
  assert.equal(run('Bash', "powershell -c 'rm src/x\\..\\..\\package.json'").code, 2, 'Windows reading leaves src/**');
  assert.equal(run('Bash', "bash -c 'echo x > src/a.js'").code, 0, 'in src/**');
});
