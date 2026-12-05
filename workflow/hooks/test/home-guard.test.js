'use strict';
// Third review of the home: the kit, approvals and locked projects reached by paths the guard could not read before.
// Rule under test: when the guard cannot tell where a command writes and a flow is open anywhere in the home, it blocks.
const test = require('node:test'); const assert = require('node:assert');
const path = require('path');
const { fs, at, project, bash, cli, setState, homeRepo, hcli, hedit, hbash, HOME } = require('./helper');

/** A home that looks like Agentio itself: kit sources, the installed .claude/ copy, and two projects. A in a bug flow at reproduce. */
function kitHome(open) {
  const w = homeRepo(); const h = w.home;
  for (const f of ['workflow/hooks/flow-guard.js', 'workflow/hooks/agentio-user-hooks.js', 'workflow/skills/flow/build-page.js', 'workflow/skills/flow/SKILL.md', 'vendor/x/LICENSE',
    'install.js', 'run-tests.js', '.claude/hooks/flow-guard.js', '.claude/settings.json', '.claude/skills/flow/SKILL.md', '.claude/skills/flow/build-page.js']) {
    fs.mkdirSync(path.dirname(h + '/' + f), { recursive: true }); fs.writeFileSync(h + '/' + f, '');
  }
  if (open !== false) assert.equal(hcli(h, w.a, 'start', 'bug', 'fix a').code, 0);
  return w;
}

test('finding 1: kit sources, the installer, the .claude folder and home-wide git are locked while any project has a flow', () => {
  const w = kitHome(); const h = w.home;
  for (const f of ['workflow/hooks/flow-guard.js', 'workflow/hooks/new.js', 'workflow/skills/flow/build-page.js', 'vendor/x/LICENSE', 'install.js', 'run-tests.js'])
    assert.equal(hedit(h, h, h + '/' + f, 'Write').code, 2, 'edit ' + f);
  for (const f of ['workflow/skills/flow/SKILL.md', 'workflow/skills/flow/LESSONS.md', '.claude/skills/flow/SKILL.md', '.claude/skills/flow/LESSONS.md'])
    assert.equal(hedit(h, h, h + '/' + f).code, 0, 'retro text stays editable: ' + f);
  const fromHome = ['node install.js --home', 'node install.js --remove .', 'node install.js --cloud', 'node install.js .', 'node ./install.js --home --cloud', 'cd workflow && node ../install.js --home',
    'rm -rf .claude', 'mv .claude x', 'chmod -R 000 .claude', 'rm -rf .claude/hooks', 'rm -rf .claude/skills/flow', 'rm -rf workflow', 'rm -rf .', 'echo x > workflow/hooks/flow-lib.js',
    'rename .claude x', 'cp -r x projects/b/../../.claude', 'git checkout HEAD~1 -- .claude', 'git restore .', 'git restore .claude', 'git reset --hard', 'git clean -fdx', 'git stash',
    'sed -i s/a/b/ install.js', 'rm -rf .cl*'];
  for (const c of fromHome) assert.equal(hbash(h, h, c).code, 2, 'from home: ' + c);
  for (const c of ['cd ../.. && node install.js --home', 'rm -rf ../../.claude', 'cp -r x ../../.claude', 'mv ../../workflow /tmp/f', 'node ../../install.js --home'])
    assert.equal(hbash(h, w.b, c).code, 2, 'from b: ' + c);
  for (const c of ['node install.js --home --check', 'node install.js --print', 'node install.js --help', 'node install.js', 'git status', 'git log -3', 'git diff', 'ls .claude', 'cat workflow/hooks/flow-guard.js', 'node run-tests.js', 'git add -A && git commit -m x'])
    assert.equal(hbash(h, h, c).code, 0, 'read-only from home: ' + c + ' ' + hbash(h, h, c).err);
  for (const c of ['rm -rf src', 'git stash', 'git checkout -- .', 'npm install x']) assert.equal(hbash(h, w.b, c).code, 0, 'b has no flow: ' + c);
  const free = kitHome(false);
  for (const c of ['rm -rf .claude', 'node install.js --home', 'echo x > workflow/hooks/flow-lib.js']) assert.equal(hbash(free.home, free.home, c).code, 0, 'no flow anywhere: ' + c);
});
test('guides: guides/lib.js is locked like install.js while a flow is open, the guides\' own .md text is not', () => {
  const w = kitHome(); const h = w.home;
  for (const f of ['guides/lib.js', 'guides/testing/SKILL.md', 'guides/INDEX.md']) { fs.mkdirSync(path.dirname(h + '/' + f), { recursive: true }); fs.writeFileSync(h + '/' + f, ''); }
  assert.equal(hedit(h, h, h + '/guides/lib.js', 'Write').code, 2, 'lib.js is loaded by install.js');
  for (const f of ['guides/testing/SKILL.md', 'guides/INDEX.md', 'guides/new/SKILL.md']) assert.equal(hedit(h, h, h + '/' + f, 'Write').code, 0, 'guide text stays editable: ' + f);
  assert.equal(hbash(h, h, 'echo x > guides/lib.js').code, 2); assert.equal(hbash(h, h, 'rm -rf guides').code, 2, 'a folder write that reaches lib.js');
  assert.equal(hbash(h, h, 'node guides/lib.js --check').code, 0, 'running it is fine');
});
test('the facts scan and its allowlist are locked like install.js while a flow is open; other scripts are not', () => {
  const w = kitHome(); const h = w.home;
  for (const f of ['scripts/facts-scan.js', 'scripts/facts-allow.json', 'scripts/other.js']) { fs.mkdirSync(path.dirname(h + '/' + f), { recursive: true }); fs.writeFileSync(h + '/' + f, ''); }
  assert.equal(hedit(h, h, h + '/scripts/facts-scan.js', 'Write').code, 2); assert.equal(hedit(h, h, h + '/scripts/facts-allow.json', 'Write').code, 2);
  assert.equal(hedit(h, h, h + '/scripts/other.js', 'Write').code, 0);
  assert.equal(hbash(h, h, 'echo x > scripts/facts-allow.json').code, 2); assert.equal(hbash(h, h, 'node scripts/facts-scan.js').code, 0, 'running it is fine');
});
test('finding 1: in a plain repo the installer and the .claude folder are locked while its flow is open', () => {
  // research work phase: project files may change, so only the kit rule can block these.
  const d = project(); cli(d, 'start', 'research', 'r'); setState(d, { phase: 'work' }); fs.mkdirSync(d + '/.claude/hooks', { recursive: true });
  fs.mkdirSync(d + '/workflow/hooks', { recursive: true }); fs.writeFileSync(d + '/workflow/hooks/agentio-user-hooks.js', ''); fs.writeFileSync(d + '/install.js', '');
  for (const c of ['rm -rf .claude', 'mv .claude x', 'rm -rf .claude/hooks', 'cp -r x .claude', 'node install.js .', 'node install.js --cloud .', 'git checkout -- .claude', 'echo {} > $HOME/.claude/flow-state/x.json', 'echo > ${X}'])
    assert.equal(bash(d, c).code, 2, c);
  for (const c of ['echo x > notes.md', 'rm -rf notes', 'node install.js --print']) assert.equal(bash(d, c).code, 0, c);
});

test('finding 2: approval cannot be forged from another project by an unreadable path or an inline script', () => {
  const w = kitHome(); const h = w.home;
  const forged = ['echo {} > $HOME/.claude/flow-state/x.json', 'echo {} > ${HOME}/.claude/flow-state/x.json', 'echo {} > ~/.claude/flow-state/x.json', 'echo {} >> ~/.claude/flow-state/x.json',
    'echo {} > %USERPROFILE%/.claude/flow-state/x.json', 'cp x ~/.claude/flow-state/', 'cp x ' + HOME + '/.claude/flow-state',
    // A Windows path in backslashes (D:\a\_temp\...\.claude): "\_" and "\." are separators there, not escapes. Written so on every OS.
    'cp x ' + HOME.replace(/\//g, '\\') + '\\.claude\\flow-state', 'echo {} > ' + HOME.replace(/\//g, '\\') + '\\.claude\\flow-state\\x.json', 'echo {} > ${X}/y.json', 'echo {} > $X', 'echo {} > $(echo x)', 'echo {} > `echo x`',
    'echo {} > %APPDATA%/x', 'echo x > ~other/x', 'pwsh -c "Set-Content $env:USERPROFILE/.claude/flow-state/x.json x"',
    'node -e "const p=require(\'os\').homedir()+\'/.claude/flow-\'+\'state/x.json\';require(\'fs\').writeFileSync(p,\'{}\')"',
    'python3 -c "open(\'x\',\'w\').write(1)"', 'perl -e "open(F,\'>x\')"', 'ruby -e "File.write(\'x\',\'y\')"', 'php -r "file_put_contents(\'x\',\'y\');"',
    'deno eval "Deno.writeTextFileSync(\'x\',\'y\')"', 'bun -e "Bun.write(\'x\',\'y\')"', 'node -p "require(\'child_process\').execSync(\'rm x\')"', '$CMD x', 'cd $D && rm x'];
  // bash drops an unquoted backslash before a letter too: these write ~/.claude/flow-state itself.
  // Inside double quotes the backslash stays (bash); a Windows tool takes it as a separator: HOME/.claude\flow-state is the state there.
  forged.push('echo {} > ~/.claude/flow-st\\ate/x.json', 'echo {} > ~/.cl\\aude/flow-state/x.json', 'cp x ~/.claude/flow-st\\\nate/', 'echo {} > "' + HOME + '/.claude\\flow-state/x.json"');
  for (const c of forged) { assert.equal(hbash(h, w.b, c).code, 2, 'from b: ' + c); assert.equal(hbash(h, h, c).code, 2, 'from home: ' + c); }
  // Quoted, the backslash stays in the name: "flow-st\ate" is the file flow-st\ate (bash) or flow-st/ate (Windows), never flow-state.
  for (const c of ['echo {} > ~/.claude/"flow-st\\ate"/x.json', "echo {} > ~/.claude/'flow-st\\ate'/x.json"]) assert.equal(hbash(h, w.b, c).code, 0, 'quoted backslash is not the state folder: ' + c);
  assert.equal(hbash(h, w.b, 'echo x > ../{a,b}/src/x.js').code, 2, 'brace reaching a'); assert.equal(hbash(h, h, 'echo x > projects/{b,a}/src/x.js').code, 2);
  assert.equal(hbash(h, w.b, 'echo x > src/{x,y}.js').code, 0, 'brace inside b only');
  for (const c of ['echo x > $HOME/out.txt', 'node -e "console.log(1)"', 'python3 -c "print(1)"', "awk '{print $1}' f", 'echo $HOME', 'ls $HOME', 'cat ~/.claude/flow-state/x.json', 'node -e "require(\'fs\').readFileSync(\'x\')"'])
    assert.equal(hbash(h, w.b, c).code, 0, 'read-only from b: ' + c + ' ' + hbash(h, w.b, c).err);
  const free = homeRepo();
  assert.equal(hbash(free.home, free.b, 'echo {} > ${X}/y.json').code, 0, 'no flow anywhere: nothing to protect');
});

test('finding 3: a symlink or a folder flag into a locked project is that project\'s file', () => {
  const w = kitHome(); fs.symlinkSync(w.a, w.b + '/link', process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(hbash(w.home, w.b, 'echo hi > link/src/app.js').code, 2);
  assert.equal(hedit(w.home, w.b, w.b + '/link/src/app.js').code, 2, 'Edit tool through the link');
  assert.equal(hedit(w.home, w.home, 'projects/b/link/src/app.js', 'Write').code, 2);
  const blocked = ['cd link && rm src/x.js', 'env -C ../a sh -c "rm src/x.js"', 'env --chdir=../a rm src/x.js', 'git -C ../a checkout -- .', 'git -C ../a stash', 'git --work-tree=../a checkout -- .',
    'npm --prefix ../a install x', 'npm --prefix=../a install x', 'make -C ../a', 'make -C../a', 'tar -C ../a -xf x.tar', 'pnpm -C ../a add x', 'pnpm --dir ../a add x', 'yarn --cwd ../a add x',
    'D=../a/src; echo > $D/app.js', 'unzip x.zip -d ../a', 'rsync -a x/ ../a/src/'];
  for (const c of blocked) assert.equal(hbash(w.home, w.b, c).code, 2, 'from b: ' + c);
  for (const c of ['git -C ../a status', 'git -C ../a log', 'pnpm -C ../a test', 'npm --prefix ../a test', 'tar -C ../a -tf x.tar', 'make -C ../b', 'echo hi > src/app.js', 'ls link/src'])
    assert.equal(hbash(w.home, w.b, c).code, 0, 'from b: ' + c + ' ' + hbash(w.home, w.b, c).err);
});

test('finding 6: from the home, git -C <project without a flow> is that project\'s git, not a subcommand named after the folder', () => {
  const w = homeRepo(); at(w.b, 'build');
  for (const c of ['git -C projects/a status', 'git -C projects/a checkout -b x', 'git -C projects/a switch -c x', 'git -C projects/a switch main', 'git -C projects/a stash', 'git -c user.name=x -C projects/a commit -m x'])
    assert.equal(hbash(w.home, w.home, c).code, 0, c + ' ' + hbash(w.home, w.home, c).err);
  assert.equal(hbash(w.home, w.home, 'git -C projects/b clean -fd').code, 2, 'b has the flow'); // stash in build is allowed now (seal catches); clean still blocks
  assert.equal(hbash(w.home, w.home, 'git -C projects/b stash').code, 0, 'stash in b at build: allowed, the seal is the net');
});

test('finding 10: dd, awk, perl, ruby, rsync, tar, unzip and make -C cannot write a locked path in a plain repo', () => {
  const d = project(); at(d, 'plan'); fs.mkdirSync(d + '/src');
  const blocked = ['dd if=/dev/zero of=src/a.js', 'awk \'{print > "src/a.js"}\' x', "awk '{print}' x > src/a.js", 'perl -e "open(F,\'>src/a.js\')"', 'ruby -e "File.write(\'src/a.js\',\'x\')"',
    'rsync -a x/ src/', 'rsync x src/a.js', 'tar -xf x.tar', 'tar xzf x.tgz', 'tar -C src -xf x.tar', 'tar -czf src/out.tgz lib', 'unzip x.zip -d src', 'unzip x.zip', 'make -C src'];
  for (const c of blocked) assert.equal(bash(d, c).code, 2, c);
  for (const c of ['tar -tf x.tar', 'unzip -l x.zip', 'tar -czf /tmp/out.tgz src', "awk '{print $1}' x", 'dd if=src/a.js of=/dev/null', 'rsync -a src/ /tmp/backup/', 'rsync -a src/ host:backup/'])
    assert.equal(bash(d, c).code, 0, c + ' ' + bash(d, c).err);
});

test('regressions held: shell forms from b into a stay blocked; a stays free when only b has a flow', () => {
  const w = kitHome();
  const into = ['cd .. && cd a && rm src/x.js', 'pushd ../a && rm src/x.js', '(cd ../a && rm src/x.js)', 'bash -c "cd ../a && rm src/x.js"', 'echo x | tee ../a/src/x.js', "sed -i 's/a/b/' ../a/src/x.js",
    'find ../a -name x -exec rm {} ;', 'cat <<EOF > ../a/src/x.js\nx\nEOF', 'echo x >| ../a/src/x.js', 'echo x >> ../a/src/x.js', 'Set-Content ../a/src/x.js x', 'echo x | Out-File ../a/src/x.js', 'mv ../a /tmp/z'];
  for (const c of into) assert.equal(hbash(w.home, w.b, c).code, 2, c);
  const v = homeRepo(); at(v.b, 'build');
  for (const c of ['npm test', 'git status', 'git commit -m x', 'ls ..', 'echo x > src/x.js', 'rm -rf src', 'git stash']) assert.equal(hbash(v.home, v.a, c).code, 0, 'a free: ' + c);
  assert.equal(hedit(v.home, v.a, v.a + '/src/x.js').code, 0);
  const n = homeRepo();
  for (const c of ['npm test', 'git status', 'git commit -m x', 'ls ..', 'echo x > src/x.js']) assert.equal(hbash(n.home, n.a, c).code, 0, 'no flow: ' + c);
});
test('finding 10 (same class): shell keywords and download tools do not hide a write', () => {
  const d = project(); at(d, 'plan'); fs.mkdirSync(d + '/src');
  for (const c of ['for f in src/*.js; do rm $f; done', 'if true; then rm src/a.js; fi', 'if x; then :; else rm src/a.js; fi', 'while true; do echo x > src/a.js; done', '{ rm src/a.js; }', '! rm src/a.js',
    'curl -o src/a.js https://x', 'curl https://x --output src/a.js', 'wget -O src/a.js https://x', 'wget -P src https://x'])
    assert.equal(bash(d, c).code, 2, c);
  for (const c of ['for f in src/*.js; do echo $f; done', 'if true; then npm test; fi', 'curl -o /tmp/f https://x', 'curl https://x'])
    assert.equal(bash(d, c).code, 0, c + ' ' + bash(d, c).err);
});
test('finding 2 (same class): a command that rebinds HOME or TMPDIR cannot use it to point at another project', () => {
  const w = kitHome();
  for (const c of ['HOME=../a; echo x > $HOME/src/x.js', 'export HOME=../a && echo x > ~/src/x.js', 'env HOME=../a sh -c "echo x > ~/src/x.js"', 'HOME=../a cd && rm src/x.js',
    'TMPDIR=../a/src; echo x > $TMPDIR/x.js', '$env:USERPROFILE = "../a"; Set-Content $env:USERPROFILE/src/x.js x'])
    assert.equal(hbash(w.home, w.b, c).code, 2, c);
  process.env.TMPDIR && assert.equal(hbash(w.home, w.b, 'echo x > $TMPDIR/flow-probe.txt').code, 0, 'TMPDIR is read when set');
});
