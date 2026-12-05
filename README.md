# Agentio

A kit for working with coding agents on tasks that need planning. Claude Code only; the hooks are guard rails, not a sandbox.
You stop three times; the agent does the rest, and hooks make sure no step is skipped.

[![ci](https://github.com/eliyamelamed1/piano-falling-tiles/actions/workflows/ci.yml/badge.svg)](https://github.com/eliyamelamed1/piano-falling-tiles/actions/workflows/ci.yml)

CI runs the full suite on Linux and Windows, Node 18 and 22.

```mermaid
flowchart LR
  Q["1 · Questions<br/>you answer"]:::you --> P["2 · Plan page<br/>you approve"]:::you
  P --> T[Tests first] --> B[Build] --> V[Verify] --> S[Simplify] --> R[Review<br/>fresh agents] --> L[Retro]
  L --> X["3 · Explain page<br/>you check"]:::you
  classDef you fill:#fdeee2,stroke:#a8400a,color:#1a2424
```

## What is in it

| Folder | What | Status |
|---|---|---|
| [`workflow/`](workflow/) | The one engine, `/flow`: the skill, its hooks + a state script, the page builders, a version for Claude app chats | Ready |
| [`install.js`](install.js) | Installs the kit into a repo, the cloud, or a chat pack | Ready |
| [`guides/`](guides/) | The how-to guides, tagged `any task` or `code only`, project values from the config, installed as skills | Ready |
| [`team/`](team/) | 6 agents (installed in `.claude/agents/`: a builder, four reviewers, a researcher), the one model table, and the rule "who wrote it does not review it" | Ready |
| [`vendor/`](vendor/) | Other people's skills copied where their license allows (unedited, with their LICENSE and a source line); the rest are links. Opt-in install | Ready |
| [`guards/`](guards/) | One launcher per event runs the engine and the generic rules (secrets, force-push, the pre-push gate ...), caps the text per turn, and checks that an approval is the user's own | Ready |
| [`factory/`](factory/) | Opt-in cards on top of `/flow`: intake rounds, risk tiers, the three stops as gates, an optional tracker, and the weekly check | Ready |
| [`evals/`](evals/) | Did a change to the kit help? Level 1 (coverage, mechanics, cost) on every change; Level 2 (blind full runs by fresh agents) before a release; the retro gate | Ready |

Why the kit is built the way it is: the decision records in [docs/decisions/](docs/decisions/). What is in it, when each thing runs, on which model and what enforces it: one page built from the repo, [docs/guide.html](docs/guide.html) (`node scripts/guide.js`; `--check` runs with `node run-tests.js`).

## guards in short

- `settings.json` runs one command per event, `.claude/guards/launch.js`: the flow's rules first, then generic ones (secrets, force-push, `rm -r` on a root, a push to main the user did not ask for, a push while checks are red). One answer per event.
- Switch a generic rule off per project: `"rules": { "<id>": false }` in `agentio.config.json`. The list: [guards/README.md](guards/README.md).
- `node guards/context.js` counts the text that loads on every turn against `contextBudget`; the hooks' own text per turn is capped.
- An approval counts only when it is your whole message, and each one leaves a receipt: the same turn says what was approved, and `flow-state.js status` lists every approval with its time and message, so a forged one is visible.

## factory in short

- Off until a project's `agentio.config.json` says `"factory": { "enabled": true }`; plain `/flow` is unchanged without it.
- A card is one file, `backlog/<id>-<slug>.md`: `node .claude/factory/cli.js new "<title>"`, then `start <id>` (a card with no risk tier is refused).
- Its stops are the flow's: the questions page shows the understanding score, the plan page is Gate A, the explain page is Gate B (acceptance proven or not, the receipts).
- The risk tier sets how many fresh reviewers sign; a tracker (Jira) is optional and never blocks; every flow ends with one decision record in `docs/decisions/`.
- `weekly-check`: once a week, with no flow open, one line offers a look at what is new for coding agents; otherwise no text. Details: [factory/README.md](factory/README.md).

## evals in short

- `node evals/check.js --compare` (also run by `node run-tests.js`): mechanics cases through a really installed kit, coverage of planted-defect review cases, and the cost; better, same or worse per case against `evals/baseline.json`. Coverage means the reviewer is told to look, not that a model caught it.
- `node evals/run.js plan|score-plan|report`: blind before/after runs by fresh agents; the kit writes the packets and the key, the orchestrating session spawns the agents. 3 runs per side, or it is noise.
- In the kit's own repo a retro rule that makes any case worse is rolled back before the flow leaves retro. Details: [evals/README.md](evals/README.md).

## /flow in one minute

- **Starts by itself** when you describe a task that needs planning. `/flow <task>` forces it.
- **Questions page**: a few questions with clickable options. Copy your answers back.
- **Plan page**: In short (problem, fix, first result), the spec open, what else the change can break, the tickets as a list, then a "stop here" line: you can approve from there. Depth is folded below. You reply `/flow ok`.
- **Tests first**: the agent cannot edit code until the task's test ran red. Approved tests are locked.
- **Proof**: the agent cannot end its turn while tests, typecheck or lint are red.
- **Review**: fresh agents (code + security; claims and numbers for research) sort findings into fix and skip-with-reason. A review or plan critique signed by the agent that wrote the work is refused ([team/INDEPENDENCE.md](team/INDEPENDENCE.md)). You see only what got fixed.
- **Retro**: the agent writes its own lessons and turns a repeated one into a rule.
- **Explain page**: summary with real numbers, the changes in the order the code runs, the review, a lesson card with a quiz, and one check for you to do by hand.

Task types: `feature`, `bug`, `refactor`, `research`. Every reply starts with the step list and ends with a `🔴 Need you` line only when it needs you.

## Install

Node 18+, Claude Code. Offline, no dependencies.

```bash
git clone https://github.com/eliyamelamed1/Agentio
cd Agentio
node install.js /path/to/your/repo          # kit into <repo>/.claude/, one launcher per event into <repo>/.claude/settings.json
node run-tests.js                           # optional: all tests
```

Commit `.claude/` and `agentio.config.json` with your code; teammates get the kit on pull. Fill in `agentio.config.json` (test, typecheck, lint commands, branches, language). Restart Claude Code and describe a task.

| Where you work | Command |
|---|---|
| A repo | `node install.js <repo>` |
| A home repo (projects inside it) | `node install.js --home [dir]` (see [Home repo](#home-repo)) |
| Claude cloud sessions (they ignore a repo's hooks) | `node install.js --cloud <repo>`, then put `sh .claude/agentio-cloud-setup.sh` in the environment's setup script |
| Claude app chats (no hooks there) | `node install.js --chat <out-dir>`: gives `flow-chat.skill` and `PROJECT-RULES.template.md` |
| Take the hooks out | `node install.js --remove <repo>` |
| A git pre-push hook that runs your checks | `node install.js --git-hook <repo>` |

Re-running updates the kit in place and keeps your config and `LESSONS.md`; an older install's hook commands are replaced by the launcher. An older install in `~/.claude` is switched off (only its hooks are removed from `~/.claude/settings.json`) so nothing fires twice. Details, commands and limits: [`workflow/INSTALL.md`](workflow/INSTALL.md).

## Home repo

Agentio itself can be the place you open Claude Code in. Your projects live inside it, each in its own folder.

```
Agentio/            <- Claude Code opens here
  .claude/          <- the kit, committed, works right after clone
  projects/         <- gitignored (projects/* in .gitignore)
    my-app/
    dashboard/
```

```bash
git clone https://github.com/eliyamelamed1/Agentio && cd Agentio
claude                                        # open Claude Code here
git clone <project-url> projects/<name>       # once per project
```

`projects/` is not synced by Agentio: push each project to its own remote. Each project gets its own flow, its own `.flow/` and its own `agentio.config.json`. The agent picks the project from the folder it works in, or by `flow-state.js use <name>`. `home` is reserved for the home itself, so a folder `projects/home` is not a project. When more than one thing waits for you (a plan to approve, a question), a bare `ok` approves nothing: reply `ok <name>`.

To set up another folder as a home: `node install.js --home <dir>` (it also adds `projects/*` and `!projects/.gitkeep` to that folder's `.gitignore`). After changing `workflow/`, run `node install.js --home` again, when no flow is open. `node install.js --home --check` fails when `.claude/` no longer matches `workflow/`, when a hook is missing or weaker in the settings (narrower matcher, shorter timeout, `disableAllHooks`), or when `"home": true` is gone.

### What is protected while a flow is open

| How | What |
|---|---|
| **Blocked before it happens** (the guard reads the tool call) | Edits by the file tools to locked tests, files outside the task, the frozen plan and the kit; shell commands whose target it can read (`>`, `rm`, `mv`, `cp`, `tee`, `sed -i` ...); commands it cannot read; running the installer; running a hook or the launcher by hand, or a script file whose text mentions them (always, flow open or not; see the limits in `workflow/INSTALL.md`); any write to Claude's own transcripts or the hooks' own records (`~/.claude/flow-state/`); an agent write that switches a rule off. |
| **Caught after it happens** (a seal: a fingerprint kept outside the repo) | The locked tests (sealed at red), every project file before the plan is approved (questions, plan, reproduce), and the approved plan; from build on, in a git project, a file outside the task (`CHANGED OUTSIDE THE TASK`, accepted only by your `scope ok`). Whatever command changed one, every prompt then shows `SEAL BROKEN in <project>: <files>`, and nothing moves on, is approved or proven until the file is restored (it heals by itself) or you type `seal ok` (`seal ok <project>` in a home; a bare `seal ok` with several broken projects clears none). A seal record that is missing or damaged counts as broken. |

So in the build phase everyday git (`pull`, `checkout main`, `revert`, `stash`, `reset --hard`) is allowed in a project: if it changes a locked test, the seal says so.

- The live hooks and page builder: `.claude/hooks/flow-*.js`, `agentio-user-hooks.js`, `independence.js`, `.claude/guards/**/*.js`, `.claude/factory/**`, `.claude/team/lib.js` and `models.json`, `.claude/skills/flow/build-page.js`, `plan-page.js`, `page-template.html` and `plan-template.html`.
- Claude settings: `.claude/settings.json`, `.claude/settings.local.json`, `~/.claude/settings.json`.
- Flow state: `~/.claude/flow-state/`; in each project `.flow/state.json`, `VERIFY.md`, `config.json`, the pages, and `plan.json`/`tasks.json` once approved.
- `agentio.config.json` and `.claude/agentio-cloud-setup.sh`.
- In a home: the sources `workflow/`, `vendor/`, `install.js`, `scripts/install/`, `run-tests.js`, `guards/*.js` (the README stays editable), `factory/*.js` and `factory/templates/`, `evals/*.js` and `evals/baseline.json` (the cases stay editable), `team/lib.js`, `team/models.json`; running the installer (only `--home --check`, `--print`, `--help` and `--chat <dir>` pass); and git in the home that moves tracked files (pull, merge, checkout of a branch, reset, restore, stash, clean).
- Not protected: the skill's `.md` text (the retro edits it), the role files (`team/roles/`, `.claude/agents/`), and a project's cards (`backlog/`, the factory's working records: the tier and acceptance that count are kept out of the repo). Build output, `node_modules`, `.env` and what `.gitignore` ignores are free.

A fingerprint of the hooks and settings is taken when a flow opens. If it changes during the flow, every prompt shows `KIT CHANGED DURING A FLOW` and nothing can be approved or proven until you type `kit ok`.

### Working on the kit itself

Clone Agentio into `projects/agentio` and work there, like any project.
The home's own copy (`workflow/`, `.claude/`, `install.js`) is locked while any flow is open.
When done, pull the change into the home and run `node install.js --home` with no flow open.

## Honest limits

- Hooks stop the normal shortcuts. They are not a security wall: a determined agent can still get around them.
- Tested by calling the hooks the way Claude Code calls them. Run the 2-minute check in `INSTALL.md` on your setup.

## Third-party skills

Other people's skills live in [`vendor/`](vendor/), one folder per author with their `LICENSE` and a `SOURCE.md` (where, which commit, when, what changed, a hash of every file). A skill is copied only where its license clearly allows it, and taken from upstream unedited; the rest are links in [`vendor/LINKS.md`](vendor/LINKS.md). The skills the flow calls install with it; every other one installs only when `agentio.config.json` lists it, e.g. `"vendor": ["task-observer", "grill-me"]`, because each installed skill adds an always-loaded description. A plain copy of the repo carries every copied skill; none ships a script that downloads anything (the two cloud-database skills still tell the agent to use the network for their subject: see Offline in vendor/README.md). More: [vendor/README.md](vendor/README.md), [decision 0012](docs/decisions/0012-third-party-skills-copied-only-where-the-license-allows.md).

<!-- vendor:start -->
| skill | license | where | installs |
|---|---|---|---|
| i-have-adhd | MIT | vendor/ayghri/i-have-adhd | with the flow |
| animation-vocabulary | MIT | vendor/emilkowalski/animation-vocabulary | opt-in |
| apple-design | MIT | vendor/emilkowalski/apple-design | opt-in |
| emil-design-eng | MIT | vendor/emilkowalski/emil-design-eng | opt-in |
| find-animation-opportunities | MIT | vendor/emilkowalski/find-animation-opportunities | opt-in |
| improve-animations | MIT | vendor/emilkowalski/improve-animations | opt-in |
| pick-ui-library | MIT | vendor/emilkowalski/pick-ui-library | opt-in |
| prototype | MIT | vendor/emilkowalski/prototype | opt-in |
| review-animations | MIT | vendor/emilkowalski/review-animations | opt-in |
| code-review | MIT | vendor/mattpocock/code-review | with the flow |
| codebase-design | MIT | vendor/mattpocock/codebase-design | opt-in |
| diagnosing-bugs | MIT | vendor/mattpocock/diagnosing-bugs | with the flow |
| domain-modeling | MIT | vendor/mattpocock/domain-modeling | opt-in |
| grill-me | MIT | vendor/mattpocock/grill-me | opt-in |
| grill-with-docs | MIT | vendor/mattpocock/grill-with-docs | opt-in |
| grilling | MIT | vendor/mattpocock/grilling | with the flow |
| improve-codebase-architecture | MIT | vendor/mattpocock/improve-codebase-architecture | opt-in |
| retro | MIT | vendor/mattpocock/retro | with the flow |
| tdd | MIT | vendor/mattpocock/tdd | with the flow |
| to-spec | MIT | vendor/mattpocock/to-spec | with the flow |
| to-tickets | MIT | vendor/mattpocock/to-tickets | with the flow |
| wayfinder | MIT | vendor/mattpocock/wayfinder | opt-in |
| writing-for-agents | MIT | vendor/mattpocock/writing-for-agents | with the flow |
| neon | Apache-2.0 | vendor/neondatabase/neon | opt-in |
| neon-postgres | Apache-2.0 | vendor/neondatabase/neon-postgres | opt-in |
| task-observer | CC-BY-4.0 | vendor/rebelytics/task-observer | opt-in |
| impeccable | Apache-2.0 | https://github.com/pbakaus/impeccable/tree/fd00b34ef636a3b69b82e500b18370664dc9274e/.claude/skills/impeccable | link only |
| neon-ai-gateway | Apache-2.0 | https://github.com/neondatabase/agent-skills/tree/main/skills/neon-ai-gateway | link only |
| neon-auth | Apache-2.0 | https://github.com/neondatabase/agent-skills/tree/main/skills/neon-auth | link only |
| neon-functions | Apache-2.0 | https://github.com/neondatabase/agent-skills/tree/main/skills/neon-functions | link only |
| neon-object-storage | Apache-2.0 | https://github.com/neondatabase/agent-skills/tree/main/skills/neon-object-storage | link only |
| neon-realtime | Apache-2.0 | https://github.com/neondatabase/agent-skills/tree/main/skills/neon-realtime | link only |
<!-- vendor:end -->

## Credits

Method skills (grilling, spec, tickets, TDD, code review, retro) from [mattpocock/skills](https://github.com/mattpocock/skills), MIT.
Reply style from [ayghri/i-have-adhd](https://github.com/ayghri/i-have-adhd), MIT.
The other copied skills and their authors: the table above and the third-party section of [LICENSE](LICENSE).

MIT © 2026 Eliya Melamed
