'use strict';
// Who wrote it does not review it (team/INDEPENDENCE.md), enforced by guards/independence.js through the flow's hooks.
// The hooks are fed JSON the way Claude Code feeds them; a sub-agent's tool call carries agent_id and agent_type (hooks reference).
const test = require('node:test'); const assert = require('node:assert');
const path = require('path');
const H = require('../workflow/hooks/test/helper');
const { project, cli, hook, say, state, setState, at, fs, L } = H;
const ROOT = path.resolve(__dirname, '..');

/** A tool call through the guard: Write of one file, by the main agent (no agent_id) or by a sub-agent. */
const write = (d, rel, agent, content) => hook('flow-guard.js', d, Object.assign({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: Object.assign({ file_path: d + '/' + rel }, content === undefined ? {} : { content }) }, agent ? { agent_id: agent, agent_type: 'reviewer' } : {}));
/** The current hash of a class, read the way a reviewer reads it: STATE hash. */
const hashOf = (d, cls) => { const r = cli(d, 'hash'); assert.equal(r.code, 0, r.err); return new RegExp('^' + cls + ' ([0-9a-f]+)$', 'm').exec(r.out)[1]; };
const sig = (role, cls, hash) => 'Reviewer: ' + role + '\nModel: sonnet\nI did not write this.\nReviewed: ' + cls + ' ' + hash + '\n';
const PASS = 'RESULT: PASS\n## Fix\n## Skipped\n- naming — reason: style only\n';
/** A feature flow in review: T1 built by `builder` through the guard (null = the main agent), tests green and verified. */
function reviewReady(builder) {
  const d = project(); at(d, 'build'); const s = state(d); s.tasks.forEach((t) => { t.redSeen = true; }); setState(d, { tasks: s.tasks });
  assert.equal(write(d, 'src/login.js', builder).code, 0); fs.mkdirSync(d + '/src', { recursive: true }); fs.writeFileSync(d + '/src/login.js', 'x');
  setState(d, { phase: 'review' }); fs.writeFileSync(d + '/green', ''); assert.equal(cli(d, 'verify').code, 0);
  return d;
}
const review = (d, writer, text) => { assert.equal(write(d, '.flow/REVIEW.md', writer, text).code, 0); fs.writeFileSync(d + '/.flow/REVIEW.md', text); };

test('Strong mode: a REVIEW.md written by the agent that wrote the code is refused, naming the rule', () => {
  const d = reviewReady('agent-b'); review(d, 'agent-b', sig('codebase-owner', 'code', hashOf(d, 'code')) + PASS);
  const r = cli(d, 'next'); assert.notEqual(r.code, 0); assert.match(r.err, /who wrote it does not review it/i); assert.match(r.err, /agent-b/);
  assert.equal(state(d).phase, 'review');
});
test('Strong mode: the main agent that built the code cannot write the review once the hooks have shown agent ids', () => {
  const d = reviewReady(null); assert.equal(write(d, 'src/_tests/login.test.js', 'agent-t').code, 0); // a sub-agent was seen: ids are on
  review(d, null, sig('codebase-owner', 'code', hashOf(d, 'code')) + PASS);
  const r = cli(d, 'next'); assert.notEqual(r.code, 0); assert.match(r.err, /who wrote it does not review it/i); assert.match(r.err, /main/);
});
test('Strong mode: a fresh reviewer agent is accepted, and the mode is said once, when the review is recorded', () => {
  const d = reviewReady(null); review(d, 'agent-r', sig('codebase-owner', 'code', hashOf(d, 'code')) + PASS);
  const r = cli(d, 'next'); assert.equal(r.code, 0, r.err); assert.equal(state(d).phase, 'retro');
  assert.equal((r.out.match(/strong mode/g) || []).length, 1, r.out);
  assert.doesNotMatch(cli(d, 'status').out, /mode/); assert.doesNotMatch(say(d, 'go on').out, /strong mode|weak mode/);
});
test('Weak mode: no agent ids seen, so the signature decides: missing, stale and wrong-role reviews are refused, a valid one passes', () => {
  const d = reviewReady(null);
  H.seenWrite(d, '.flow/REVIEW.md', PASS);
  assert.match(cli(d, 'next').err, /Reviewer:/, 'no signature');
  const old = hashOf(d, 'code'); fs.writeFileSync(d + '/src/login.js', 'changed'); assert.equal(cli(d, 'verify').code, 0);
  H.seenWrite(d, '.flow/REVIEW.md', sig('codebase-owner', 'code', old) + PASS);
  assert.match(cli(d, 'next').err, /stale|older version/i, 'a review of an older version');
  H.seenWrite(d, '.flow/REVIEW.md', sig('builder', 'code', hashOf(d, 'code')) + PASS);
  assert.match(cli(d, 'next').err, /builder.*reviews/i, 'a role whose reviews: list does not cover code');
  H.seenWrite(d, '.flow/REVIEW.md', sig('codebase-owner', 'plan', hashOf(d, 'code')) + PASS);
  assert.notEqual(cli(d, 'next').code, 0, 'the wrong class');
  H.seenWrite(d, '.flow/REVIEW.md', sig('codebase-owner', 'code', hashOf(d, 'code')) + sig('codebase-owner', 'code', hashOf(d, 'code')) + PASS);
  const r = cli(d, 'next'); assert.equal(r.code, 0, r.err); assert.match(r.out, /weak mode/); assert.match(r.out, /not identity/);
});
test('A FAIL review must be independent too; the next round starts with a clean list of review writers', () => {
  const d = reviewReady(null); review(d, 'agent-r1', sig('codebase-owner', 'code', hashOf(d, 'code')) + 'RESULT: FAIL\n## Fix\n- a\n');
  assert.equal(cli(d, 'next').code, 0); assert.equal(state(d).phase, 'build');
  setState(d, { phase: 'review' }); assert.equal(cli(d, 'verify').code, 0);
  review(d, 'agent-r2', sig('codebase-owner', 'code', hashOf(d, 'code')) + PASS);
  assert.equal(cli(d, 'next').code, 0, cli(d, 'status').err);
});
test('Research: the result is reviewed the same way, as class result', () => {
  const d = project(); cli(d, 'start', 'research', 'compare two options');
  setState(d, { phase: 'work', approvals: { plan: true, explain: false }, tasks: [{ id: 'T1', title: 'look' }], current: 'T1' });
  assert.equal(write(d, 'notes/result.md', 'agent-w').code, 0); fs.mkdirSync(d + '/notes'); fs.writeFileSync(d + '/notes/result.md', 'r');
  assert.equal(cli(d, 'next').code, 0); assert.equal(state(d).phase, 'review');
  review(d, 'agent-w', sig('research-auditor', 'result', hashOf(d, 'result')) + PASS);
  assert.match(cli(d, 'next').err, /who wrote it does not review it/i);
  review(d, 'agent-x', sig('researcher', 'result', hashOf(d, 'result')) + PASS);
  assert.match(cli(d, 'next').err, /role researcher does not review the result/, 'the researcher writes results; it never reviews one');
  review(d, 'agent-x', sig('research-auditor', 'result', hashOf(d, 'result')) + PASS);
  assert.equal(cli(d, 'next').code, 0);
});

/** A plan written through the guard by `author`, its page built, and nothing else. */
function planReady(author) {
  const d = project(); at(d, 'plan'); fs.rmSync(d + '/.flow/PLAN-CRITIC.md', { force: true });
  assert.equal(write(d, '.flow/plan.json', author).code, 0); assert.equal(write(d, '.flow/tasks.json', author).code, 0);
  return d;
}
const critic = (d, writer, role) => { const text = sig(role || 'definition-checker', 'plan', hashOf(d, 'plan')) + '- a finding\n'; assert.equal(write(d, '.flow/PLAN-CRITIC.md', writer, text).code, 0); fs.writeFileSync(d + '/.flow/PLAN-CRITIC.md', text); };

test('Plan approval is refused with a clear line until a plan-critic record exists; with an independent one it works', () => {
  const d = planReady(null);
  const r = say(d, '/flow ok'); assert.match(r.out, /Nothing was approved/); assert.match(r.out, /PLAN-CRITIC\.md/); assert.equal(state(d).approvals.plan, false);
  critic(d, 'agent-c');
  const ok = say(d, '/flow ok'); assert.match(ok.out, /The user approved the plan/); assert.equal(state(d).approvals.plan, true);
  assert.match(ok.out, /strong mode/); assert.equal((ok.out.match(/strong mode|weak mode/g) || []).length, 1);
});
test('A plan critic that is the plan\'s author is refused', () => {
  const d = planReady('agent-p'); critic(d, 'agent-p');
  const r = say(d, '/flow ok'); assert.match(r.out, /Nothing was approved/); assert.match(r.out, /who wrote it does not review it/i); assert.equal(state(d).approvals.plan, false);
  const m = planReady(null); assert.equal(write(m, '.flow/LATER.md', 'agent-z').code, 0); critic(m, null); // ids seen, and the main agent critiques its own plan
  assert.match(say(m, '/flow ok').out, /who wrote it does not review it/i);
});
test('A plan critic record of an older plan is stale: the plan changed after the critic read it', () => {
  const d = planReady(null); critic(d, 'agent-c');
  const p = JSON.parse(fs.readFileSync(d + '/.flow/plan.json', 'utf8')); p.title = 'y'; fs.writeFileSync(d + '/.flow/plan.json', JSON.stringify(p)); H.page(d);
  const r = say(d, '/flow ok'); assert.match(r.out, /stale|older version/i); assert.equal(state(d).approvals.plan, false);
});
test('Weak mode for the plan: a signed critic record with a reviewer role passes; a builder role does not', () => {
  const d = project(); at(d, 'plan'); assert.equal(state(d).approvals.plan, false);
  H.seenWrite(d, '.flow/PLAN-CRITIC.md', sig('builder', 'plan', hashOf(d, 'plan')));
  assert.match(say(d, '/flow ok').out, /builder/);
  H.seenWrite(d, '.flow/PLAN-CRITIC.md', sig('definition-checker', 'plan', hashOf(d, 'plan')));
  const r = say(d, '/flow ok'); assert.match(r.out, /approved the plan/); assert.match(r.out, /weak mode/);
});

test('Guard: guards/independence.js, team/lib.js and team/models.json are protected during a flow; role .md files are editable', () => {
  const guard = fs.readFileSync(path.join(ROOT, 'workflow', 'hooks', 'flow-guard.js'), 'utf8');
  const src = eval(/const KIT_SOURCE = (\/.*\/);/.exec(guard)[1]); const inProject = eval(/const KIT_IN_PROJECT = (\/.*\/);/.exec(guard)[1]);
  for (const f of ['guards/independence.js', 'team/lib.js', 'team/models.json']) assert.ok(src.test(f), f);
  for (const f of ['team/roles/builder.md', 'team/README.md', 'team/INDEPENDENCE.md', 'guards/README.md']) assert.equal(src.test(f), false, f);
  for (const f of ['.claude/hooks/independence.js', '.claude/team/lib.js', '.claude/team/models.json']) assert.ok(inProject.test(f), f);
  assert.equal(inProject.test('.claude/agents/builder.md'), false);
  const h = H.homeRepo(); fs.mkdirSync(h.home + '/team/roles', { recursive: true }); fs.mkdirSync(h.home + '/guards', { recursive: true });
  for (const f of ['team/lib.js', 'team/models.json', 'guards/independence.js']) fs.writeFileSync(h.home + '/' + f, 'x');
  H.hcli(h.home, h.a, 'start', 'feature', 'x');
  for (const f of ['team/lib.js', 'team/models.json', 'guards/independence.js']) assert.equal(H.hedit(h.home, h.home, h.home + '/' + f).code, 2, f);
  assert.equal(H.hedit(h.home, h.home, h.home + '/team/roles/builder.md').code, 0);
});
test('The tamper check fingerprints the independence guard and the model table', () => {
  const K = require(path.join(ROOT, 'workflow', 'hooks', 'flow-kit.js')); const keys = Object.keys(K.snapshot(ROOT));
  for (const k of ['../guards/independence.js', '../team/lib.js', '../team/models.json']) assert.ok(keys.includes(k), k + ' in ' + keys.join());
});
test('The mode line does not grow flow-turn: an ordinary prompt prints no more than before T4', () => {
  const BEFORE = { plan: 787, build: 680, review: 686, none: 427 }; // measured on the code before this ticket, repo path removed
  // The hooks print the repo path with forward slashes (L.norm); on Windows ROOT has backslashes, so both spellings go.
  const strip = (s) => s.split(ROOT).join('').split(ROOT.replace(/\\/g, '/')).join('');
  for (const ph of ['plan', 'build', 'review']) { const d = project(); at(d, ph); const o = strip(say(d, 'hello there').out); assert.ok(o.length <= BEFORE[ph], ph + ': ' + o.length); assert.doesNotMatch(o, /strong mode|weak mode/); }
  assert.ok(strip(say(project(), 'hello there').out).length <= BEFORE.none);
});

// ---- the main agent runs the flow: in strong mode it is never a reviewer (team/INDEPENDENCE.md) ----
const MAIN_REFUSED = /the main agent runs the flow, so it cannot be the reviewer: spawn a reviewer agent/;
test('Strong mode: a REVIEW.md whose final writer is the main agent is refused even when a sub-agent built the code', () => {
  const d = reviewReady('builder-1'); review(d, null, sig('codebase-owner', 'code', hashOf(d, 'code')) + PASS);
  const r = cli(d, 'next'); assert.notEqual(r.code, 0); assert.match(r.err, MAIN_REFUSED); assert.match(r.err, /who wrote it does not review it/i); assert.equal(state(d).phase, 'review');
  review(d, 'reviewer-1', sig('codebase-owner', 'code', hashOf(d, 'code')) + PASS); assert.equal(cli(d, 'next').code, 0, 'a reviewer agent writing it again is accepted');
});
test('Strong mode: a main-agent Edit on top of a reviewer\'s record makes the main agent a writer of it: refused', () => {
  const d = reviewReady('builder-1'); const text = sig('codebase-owner', 'code', hashOf(d, 'code')) + PASS; review(d, 'reviewer-1', text);
  const e = { file_path: d + '/.flow/REVIEW.md', old_string: 'RESULT: PASS', new_string: 'RESULT: PASS\n' }; const next = text.replace(e.old_string, e.new_string);
  assert.equal(hook('flow-guard.js', d, { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: e }).code, 0); fs.writeFileSync(d + '/.flow/REVIEW.md', next);
  assert.match(cli(d, 'next').err, MAIN_REFUSED);
});
test('Strong mode: the plan critic record written by the main agent is refused', () => {
  const d = planReady('builder-1'); critic(d, null);
  const r = say(d, '/flow ok'); assert.match(r.out, /Nothing was approved/); assert.match(r.out, MAIN_REFUSED); assert.equal(state(d).approvals.plan, false);
});
test('Weak mode is unchanged: a bug flow the main agent did alone, with no sub-agent ever seen, passes on the signed header', () => {
  const d = project(); cli(d, 'start', 'bug', 'fix it'); setState(d, { phase: 'review', approvals: { plan: true, explain: false } });
  fs.mkdirSync(d + '/src', { recursive: true }); fs.writeFileSync(d + '/src/a.js', 'x'); // the main agent's own work: no agent id anywhere in this flow
  fs.writeFileSync(d + '/green', ''); assert.equal(cli(d, 'verify').code, 0);
  review(d, null, sig('codebase-owner', 'code', hashOf(d, 'code')) + PASS);
  const r = cli(d, 'next'); assert.equal(r.code, 0, r.err); assert.match(r.out, /weak mode/);
});
test('The main agent wrote the code, then ONE reviewer sub-agent wrote the review: accepted in strong mode', () => {
  const d = reviewReady(null); review(d, 'reviewer-1', sig('codebase-owner', 'code', hashOf(d, 'code')) + PASS);
  const r = cli(d, 'next'); assert.equal(r.code, 0, r.err); assert.match(r.out, /strong mode/);
});
