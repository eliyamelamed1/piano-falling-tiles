#!/usr/bin/env node
'use strict';
// PreToolUse hook for Edit, Write, MultiEdit, NotebookEdit, Bash and PowerShell.
// Exit 2 blocks the tool call; the text on stderr is shown to the agent as the reason.
// flow-walk.js turns a command into the paths it may write. Two passes then run:
//  1. once, while any flow is open: the kit (hooks, settings, state, the installer and its sources) and writes the guard cannot read.
//     Those reach every project, so they are blocked from anywhere.
//  2. per project with an open flow (in a home: each one, seeing only its own files): that project's phase and task rules.
const fs = require('fs');
const path = require('path');
const L = require('./flow-lib');
const H = require('./flow-home');
const W = require('./flow-walk');
const M = require('./flow-match');
const S = require('./flow-seal');
class Blocked { constructor(text) { this.text = text; } }
const block = (why) => { throw new Blocked('[flow-guard] Blocked: ' + why + '\nIf this block is wrong, tell the user. They can type /flow add <file> or /flow off.\n'); };
/** Who wrote what, for "who wrote it does not review it" (guards/independence.js). */
const record = (written, input) => { if (written && written.length) L.guard('independence').record(written, input); };
/** One PreToolUse call: { block: text } or { written } (the writes the independence guard records). Run alone, the file records them at
 *  once; the launcher (guards/launch.js) passes record: false and records them only after every rule let the call through.
 *  Fail closed: a guard that crashes blocks (Claude Code lets a call through on any exit but 2). */
function run(input, opts) {
  try { const written = main(input || {}); if (!opts || opts.record !== false) record(written, input); return { written }; } catch (e) {
    if (e instanceof Blocked) return { block: e.text };
    try { block('the guard could not read this command (' + String((e && e.message) || e).slice(0, 120) + '), so it does not run while a flow is open.'); } catch (b) { return { block: b.text }; }
  }
}
module.exports = { run, record };
if (require.main === module) { const r = run(L.readStdin()); if (r.block) { process.stderr.write(r.block); process.exit(2); } }

function main(input) {
const root = L.projectDir(input);
const homeRepo = H.isHome(root) ? root : null;
const tool = input.tool_name || '';
const ti = input.tool_input || {};
const home = L.real(L.home());
const startDir = L.real(L.clean(path.resolve(root, L.norm(input.cwd || root))));
// The kit inside a project (.claude/ and agentio.config.json). The agent never edits it while that project's flow is open.
const KIT_IN_PROJECT = /^(\.claude\/hooks\/(flow-[^/]*\.js|agentio-user-hooks\.js|independence\.js)|\.claude\/guards\/.+\.js|\.claude\/factory\/.+|\.claude\/team\/(lib\.js|models\.json|roles\.json)|\.claude\/settings(\.local)?\.json|\.claude\/skills\/flow\/(build-page\.js|plan-page\.js|page-template\.html|plan-template\.html)|agentio\.config\.json|\.claude\/agentio-cloud-setup\.sh)$/;
// The evals' scripts and baseline are locked like them: the retro gate and the scores must not be edited to pass; the cases stay editable.
// The kit's sources in a home: install.js copies them over the live hooks, so they are as live as the hooks (the independence guard and the model table too; the role .md files stay editable). guides/lib.js is loaded by install.js; the facts scan and its allowlist decide what may ship, so they are locked too; the guides' own .md text stays editable.
const KIT_SOURCE = /^(workflow\/.+|vendor\/.+|factory\/(.+\.js|templates\/.+)|evals\/([^/]+\.js|baseline\.json)|install\.js|scripts\/install\/.+\.js|run-tests\.js|guides\/lib\.js|scripts\/facts-(scan\.js|allow\.json)|guards\/.+\.js|team\/(lib\.js|models\.json|roles\.json))$/;
// The skill's own text (SKILL.md, LESSONS.md ...) stays editable in every phase: the retro improves it. Its source too.
const SKILL_TEXT = /^(\.claude|workflow)\/skills\/flow\/[^/]+\.md$/i;
// The real state is outside the repo; the message names it, and the one command only the user can type (flow-turn handles it).
const CORRUPT = (dir, name) => L.damaged(dir, name, !!homeRepo);

// ---- which flows are open ----
const flows = [];
if (!homeRepo) {
  const state = L.readState(root);
  if (state && state.corrupt) block(CORRUPT(root, path.basename(root)));
  if (L.isOn(state)) flows.push({ dir: root, state });
} else {
  for (const dir of H.projects(homeRepo)) {
    const state = L.readState(dir);
    // A damaged state locks only its own project: it is checked as a flow where no project file may change.
    if (state && state.corrupt) flows.push({ dir, corrupt: CORRUPT(dir, H.nameOf(homeRepo, dir)), state: { active: true, type: 'feature', phase: 'questions', approvals: {}, tasks: [] } });
    else if (L.isOn(state)) flows.push({ dir, state });
  }
}
// ---- what this call writes ----
// A command under a missing or unknown tool name is still read as a shell command (both readings in full): fail closed, never skipped.
const shell = tool === 'Bash' || tool === 'PowerShell' || (typeof ti.command === 'string' && !ti.file_path && !ti.notebook_path);
W.hookDirs.push(root + '/.claude/hooks', root + '/workflow/hooks', root + '/.claude/guards', root + '/guards');
// A script file the guard reads before it runs (flow-walk scriptRun): the kit's own scripts are trusted, the rest are read.
W.trusted.push((abs) => { const r = L.rel(L.real(root), abs); return r !== null && (KIT_IN_PROJECT.test(r) || (H.isHome(root) || fs.existsSync(root + '/workflow/hooks/flow-lib.js')) && KIT_SOURCE.test(r)); });
let items;
try {
  items = shell ? W.walkFor(tool, ti.command, startDir, home) : ti.file_path || ti.notebook_path ? [W.fileTarget(ti.file_path || ti.notebook_path, startDir, home)] : [];
} catch (e) { if (!flows.length) return []; throw e; }
// Always, flow open or not: a kit hook run by hand reads a fake prompt, so it could approve, "kit ok", "seal ok" or reset.
const hookRun = items.find((it) => it.kind === 'hookrun');
const scriptRun = items.find((it) => it.kind === 'scriptrun');
if (scriptRun) block('this runs a script that reaches the kit (' + scriptRun.why + '). Hooks are run by Claude Code only: a script that feeds them a made-up prompt, or changes their state or settings, would pass for the user. Run flow-state.js for phase changes; ask the user for the rest.');
// Always: Claude's own transcripts are the user's record of what was said; the agent never rewrites them.
const projectsDir = L.real(L.norm(process.env.CLAUDE_CONFIG_DIR || home + '/.claude') + '/projects');
const transcriptHit = items.find((it) => it.kind === 'path' && (isTranscript(projectsDir, it.abs) || (it.folder && W.reaches(it, projectsDir + '/p/s.jsonl'))));
if (transcriptHit) block('Claude\'s own transcripts (' + projectsDir + ') cannot be changed: they are the user\'s record of what was said.');
// Always: the out-of-repo records (flow state, approval receipts, push consent, the pre-push gate's green record) are the hooks' own.
const stateDir = L.real(L.stateHome());
const stateHit = items.find((it) => it.kind === 'path' && (L.rel(stateDir, it.abs) !== null || (it.folder && W.reaches(it, stateDir + '/x'))));
if (stateHit) block('the hooks\' own records (' + stateDir + ': flow state, approval receipts, push consent, green runs) are written by the hooks only.');
if (hookRun) block('this runs a kit hook by hand (' + hookRun.why + '). Hooks are run by Claude Code only: fed a made-up prompt, they would take it as the user\'s (an approval, "kit ok", "seal ok", /flow reset). Use flow-state.js for phase changes; ask the user for the rest.');
if (!flows.length) return [];
const openNames = flows.map((f) => (homeRepo ? H.nameOf(homeRepo, f.dir) : path.basename(f.dir))).join(', ');

// A tool run by npx and friends: its path arguments count only outside the project it runs in (inside, the tool is the user's own).
const startProject = homeRepo ? H.projectOf(homeRepo, startDir) : root;
items = items.filter((it) => !(it.viaTool && startProject && L.rel(L.real(startProject), it.abs) !== null));

// ---- pass 1: once for all flows ----
for (const it of items) {
  if (it.kind === 'unsure') block('the guard cannot tell which files this command changes (' + it.why + '), and files cannot be changed blind while a flow is open (' + openNames + '). Write each path out (no variables, globs or inline scripts), or use the Edit tool.');
  if (it.kind === 'install') block('install.js rewrites the live flow hooks and Claude settings, so it cannot run while a flow is open (' + openNames + '). Ask the user to run it after the flow ends.');
}
const realHome = homeRepo ? L.real(homeRepo) : null;
const kitRoots = flows.map((f) => L.real(f.dir)).concat(realHome ? [realHome] : []);
function isKitFile(abs) {
  const a = L.lower(abs), h = L.lower(home) + '/.claude';
  if (a.startsWith(h + '/hooks/flow-') || a.startsWith(h + '/flow-state/') || a === h + '/flow-state' || a === h + '/settings.json' || a === h + '/settings.local.json' || ['build-page.js', 'plan-page.js', 'page-template.html', 'plan-template.html'].some((f) => a === h + '/skills/flow/' + f)) return true;
  if (kitRoots.some((k) => { const r = L.rel(k, abs); return r !== null && KIT_IN_PROJECT.test(L.lower(r)); })) return true;
  const rs = realHome ? L.rel(realHome, abs) : null;
  return rs !== null && KIT_SOURCE.test(rs) && !SKILL_TEXT.test(rs);
}
// One file in each kit folder: a write whose folder holds one of these (rm -rf .claude, git restore ., cp -r x ~/.claude) reaches the kit.
const anchors = [home + '/.claude/hooks/flow-guard.js', home + '/.claude/flow-state/x', home + '/.claude/settings.json', home + '/.claude/skills/flow/build-page.js']
  // A project's own kit counts where it has one: a project without .claude/ is not "the kit" (that wording would mislead).
  .concat(...kitRoots.map((k) => (fs.existsSync(k + '/.claude') ? [k + '/.claude/hooks/flow-guard.js', k + '/.claude/guards/launch.js', k + '/.claude/settings.json', k + '/.claude/skills/flow/build-page.js', k + '/.claude/factory/lib.js'] : []).concat(fs.existsSync(k + '/agentio.config.json') ? [k + '/agentio.config.json'] : [])))
  .concat(realHome ? ['workflow/hooks/flow-guard.js', 'workflow/skills/flow/build-page.js', 'vendor/x', 'install.js', 'scripts/install/copy.js', 'run-tests.js', 'guides/lib.js', 'scripts/facts-scan.js', 'guards/independence.js', 'guards/launch.js', 'team/lib.js', 'factory/lib.js'].map((f) => realHome + '/' + f) : []);
const KIT_GIT = (sub) => 'git ' + sub + ' runs on the home repo, and this would change the kit while a flow is open (' + openNames + ') — finish or `/flow off` first. git push, fetch, status, add and commit are fine.';
for (const it of items) {
  // git in the home moves the home's tracked files, the kit among them. In a project the tamper check (flow-kit.js) is the net.
  if (it.kind === 'git' && realHome && H.same(it.abs, realHome) && anchors.some((a) => fs.existsSync(a))) block(KIT_GIT(it.sub));
  if (it.kind === 'path' && (isKitFile(it.abs) || (it.folder && anchors.some((a) => W.reaches(it, a)))))
    block(it.gitSub && realHome && L.rel(realHome, it.abs) !== null ? KIT_GIT(it.gitSub) : 'the flow hooks, their state, Claude settings and the kit cannot be changed while a flow is open (' + openNames + ').');
}

// ---- pass 2: each open project's own rules ----
function guardProject(f) {
  const dir = f.dir; const state = f.state; const rdir = L.real(dir);
  const STATE_CLI = 'node "' + L.norm(__dirname) + '/flow-state.js"' + (homeRepo ? ' --project ' + H.nameOf(homeRepo, dir) : '');
  const isHomeFlow = homeRepo && H.same(rdir, realHome);
  const code = state.type !== 'research';
  const NO_EDIT = code ? ['questions', 'plan', 'reproduce', 'retro', 'explain'] : ['questions', 'plan']; // research has a plan stop too: nothing changes before it is approved
  const noEdit = NO_EDIT.includes(state.phase);
  const whyNoEdit = f.corrupt ? f.corrupt : state.phase === 'plan' || state.phase === 'questions' ? 'the plan is not approved yet (phase: ' + state.phase + '). Only files under .flow/ may change now.' : 'no project file may change in the ' + state.phase + ' phase. Only files under .flow/ may change now.';
  /** Path inside this project; '' when the write's folder holds the project; null when it is not this project's.
   *  The home's flow does not own the files of its projects. */
  const relOf = (it) => {
    const r = L.rel(rdir, it.abs);
    if (r !== null) return isHomeFlow && !H.same(H.projectOf(realHome, it.abs), realHome) ? null : r;
    return W.reaches(it, rdir) ? '' : null;
  };
  // Files the agent never writes. The plan files freeze once the user approved them.
  function protectedWhy(r) {
    if (/^\.flow\/(state\.json|VERIFY\.md)$/i.test(r) || /^\.flow\/state\.json\./i.test(r)) return r + ' is written by the hooks only.';
    if (/^\.flow\/[^/]+\.html$/i.test(r)) return r + ' is built by build-page.js only (run PAGE).';
    if (/^\.flow\/config\.json$/i.test(r)) return r + ' is set by the user only (it holds the test commands).';
    if (state.approvals && state.approvals.plan && /^\.flow\/(plan|tasks)\.json$/i.test(r)) return r + ' is frozen: the user approved this plan. A change to the plan goes through the user.';
    return null;
  }
  const PROTECTED = ['.flow/state.json', '.flow/VERIFY.md', '.flow/config.json', '.flow/plan.html', '.flow/plan.json', '.flow/tasks.json'];
  function taskRules(r, it) {
    const owner = (state.tasks || []).find((t) => L.matchAny(t.tests, r));
    if (owner || L.isTestFile(r)) {
      if (owner && owner.locked) block(r + ' is locked: it already ran red for ' + owner.id + '. A test is not changed to make it pass. New tests go in a new test file. If this test itself is wrong, ask the user to type /flow unlock.');
      return;
    }
    if (state.phase === 'tests') block('tests first. In the tests phase only test files may change. ' + r + ' is not a test file.');
    if (state.phase === 'build') {
      const cur = L.currentTask(state);
      if (!cur) block('no current task. Run: ' + STATE_CLI + ' task <id>');
      if (!L.matchAny(cur.files, r)) {
        const other = (state.tasks || []).find((t) => L.matchAny(t.files, r));
        const how = other ? ' It belongs to ' + other.id + ': run ' + STATE_CLI + ' task ' + other.id
          : (it && it.pkg ? ' Adding a package changes ' + r + '. If the task needs it, ask the user to type /flow add ' + r + ', then run the command again.'
            : ' If the task needs it, ask the user to type /flow add ' + r + '. Out-of-scope ideas go to .flow/LATER.md.');
        block(r + ' is not in task ' + cur.id + ' (its files: ' + cur.files.join(', ') + ').' + how);
      }
      if (!cur.redSeen) block('the test of ' + cur.id + ' has not run red yet. Write the test, then run: ' + STATE_CLI + ' red');
    } else {
      const owner2 = (state.tasks || []).find((t) => L.matchAny(t.files, r));
      if (!owner2) block(r + ' is not in any task of the approved plan.');
      if (!owner2.redSeen) block('the test of ' + owner2.id + ' never ran red.');
    }
  }
  /** The extra reading of a backslash: a locked test, named or inside a folder it reaches, and a folder in a code flow. */
  function altRules(r, it) {
    for (const t of (state.tasks || []).filter((x) => x.locked)) {
      const hit = it.folder ? (t.tests || []).find((g) => W.reaches(it, rdir + '/' + L.norm(g).replace(/^\.\//, '').split(/[*?{[]/)[0].replace(/\/+$/, ''))) : L.matchAny(t.tests, r) ? r : null;
      if (hit) block((it.folder ? 'this command changes ' + (r ? r + '/' : 'the whole project folder') + ', which holds ' + hit + '. It' : r) + ' is locked: it already ran red for ' + t.id + '. A test is not changed to make it pass. If this test itself is wrong, ask the user to type /flow unlock.');
    }
    if (code && it.folder) block('this command changes files the guard cannot name (' + (it.raw || r) + ' is a folder). Name the files directly, or ask the user.');
  }
  const globs = (state.tasks || []).flatMap((t) => [].concat(t.files || [], t.tests || [])).map((g) => L.norm(g).replace(/^\.\//, ''));
  /** Build output, local files and what .gitignore ignores are no part of the change, unless a task or flow file is under them. */
  const localOnly = (r, folder) => !!r && M.localOnly(rdir, r) && !L.isTestFile(r) && !L.matchAny(globs, r) && r !== '.flow' && !r.startsWith('.flow/')
    && !(folder && globs.some((g) => { const pre = g.split(/[*?{[]/)[0].replace(/\/+$/, ''); return !pre || pre === r || pre.startsWith(r + '/'); }));
  let newList = null; const newOnes = (d, st) => (newList = newList || S.newFiles(d, st));
  const locked = noEdit || state.phase === 'tests';
  for (const it of items) {
    if (it.kind === 'git') {
      // git on this project's work tree. push and fetch never get here (they change no working file).
      if (L.rel(rdir, it.abs) === null || (isHomeFlow && !H.same(it.abs, rdir))) continue;
      if (it.discard) block('git ' + it.sub + ' deletes untracked files the guard cannot name (new tests among them). Delete files by name, or ask the user.');
      if (locked) block('git ' + it.sub + ' can change tracked files, and ' + (f.corrupt ? f.corrupt : ['plan', 'questions'].includes(state.phase) ? 'the plan is not approved yet' : 'project files are locked in the ' + state.phase + ' phase') + '. git push and git fetch are fine.');
      continue;
    }
    const r = relOf(it);
    if (r === null) continue;
    const p = protectedWhy(r); if (p) block(p + (shell ? ' To change phase run: ' + STATE_CLI + ' next' : ''));
    if (it.folder) {
      const hit = PROTECTED.find((x) => protectedWhy(x) && W.reaches(it, rdir + '/' + x));
      if (hit) block((it.gitSub ? 'git ' + it.gitSub + ' can change tracked files in ' + (r || 'the whole project') : 'this command changes ' + (r ? r + '/' : 'the whole project folder')) + ', which holds ' + hit + '. ' + protectedWhy(hit).replace(/^./, (x) => x.toUpperCase()) + ' Change or delete files by name instead.');
    }
    if (it.mkdir) continue; // a new empty folder changes no file
    // A review record's content is hashed here, at PreToolUse, from the tool input (guards/independence.js). A shell write has no
    // content to read beforehand, and a notebook edit is no way to write a markdown record.
    if (!f.corrupt && !it.rm && (shell || tool === 'NotebookEdit')) {
      const IND = L.guard('independence');
      const rec = IND.RECORDS[IND.classify(r)] ? r : null;
      const folderHit = !rec && it.folder && Object.values(IND.RECORDS).map((x) => '.flow/' + x).find((x) => W.reaches(it, rdir + '/' + x));
      if (rec || folderHit) block((tool === 'NotebookEdit' ? 'a review record is not a notebook: ' : '') + 'write the review record with the Write tool, so the hooks can record exactly what the reviewer wrote (' + (rec || folderHit) + '; ' + IND.RULE + ').');
    }
    if (r.startsWith('.flow/') && !it.alt) written.push({ dir, rel: r });
    if (r.startsWith('.flow/') || r === '.flow' || (!it.folder && SKILL_TEXT.test(r))) continue;
    // The factory's cards are its working records (L.cardsDir): edited in every phase, like .flow/; out of the seals too.
    const cards = L.cardsDir(dir); if (cards && (r === cards || r.startsWith(cards + '/'))) continue;
    if (localOnly(r, it.folder)) continue;
    if (it.redirect && /\.(log|txt|out)$/i.test(r) && !fs.existsSync(it.abs)) continue; // new scratch output file
    if (!it.alt) written.push({ dir, rel: r }); // a change to the work itself; blocked below, or allowed and then recorded
    // In a phase sealed as a whole tree, a file the seal reports as new may be deleted (the advice of the seal line): that file only.
    if (noEdit && it.rm && !it.folder && !f.corrupt && newOnes(dir, state).some((n) => n === r || (process.platform === 'win32' && n.toLowerCase() === r.toLowerCase()))) continue;
    if (noEdit) block(whyNoEdit + (shell ? ' This command changes ' + (r || 'files') + '.' : ''));
    // The reading of a backslash the tool's shell does not use (flow-walk): it can reach what is protected (above: the kit, the state,
    // the plan files, a locked phase), a locked test or a folder the guard cannot name; the task's scope is the shell's own reading.
    if (it.alt) { altRules(r, it); continue; }
    if (!code) continue;
    if (it.folder) block('this command changes files the guard cannot name (' + (it.raw || r) + ' is a folder). Name the files directly, or ask the user.');
    taskRules(r, it);
  }
}
// Who wrote what, for 'who wrote it does not review it' (guards/independence.js): recorded only when nothing above blocked the call.
const written = [];
for (const f of flows) guardProject(f);
return written;
}
/** A write that lands on a transcript: a .jsonl under projects/, a sub-agent's transcript, or a whole project folder of them. Claude's
 *  own memory files beside them (projects/<p>/memory/) stay writable. */
function isTranscript(projectsDir, abs) {
  const r = L.rel(projectsDir, abs); if (r === null) return false;
  return r === '' || !r.includes('/') || /\.jsonl$/i.test(r) || r.split('/').includes('subagents');
}
