'use strict';
// What a shell command line may write, for flow-guard. Follows the folder the command runs in (cd, pushd, -C, --prefix ...),
// resolves every target to a real path (symlinks too), and says "unsure" when it cannot tell where a write lands:
// a variable, a command substitution, an inline script, a wrapper it cannot read. The guard blocks "unsure" while any flow is open,
// so one rule covers every spelling of an unreadable target instead of one rule per command.
const fs = require('fs'); const path = require('path');
const L = require('./flow-lib');
const { parse, writes, inner, quote, SHELL_WRAP, NULLS } = require('./flow-shell');
const C = require('./flow-cmds'); const M = require('./flow-match');
const { LAUNCHER, HOOK_TEXT, scriptRun, scriptReach, SHELLS, trusted } = require('./flow-script');
// Caps on the work one command may cost: the hook has a time limit, and a hook that runs out of time lets the call through.
const MAX_CMD = 20000;
const MAX_CDS = 1000; // folder changes (cd, pushd, -C ...) one command may make; past it the guard stops reading: unsure
const MAX_DEPTH = 256; // segments in one path; a deeper one is unsure (a long "cd x && cd x ..." chain builds one)
const tooDeep = (p) => p.split('/').length > MAX_DEPTH;

const UNREADABLE = /[$`]|%[A-Za-z_][A-Za-z0-9_]*%|^~/;
const GLOB = /[*?[]/;
// A backslash the two readings of parse() differ on: before a plain character (\a \_ \. \- \1).
const WIN_BACKSLASH = /\\[^\s'"$`\\;&|<>(){}*?[\]!#]/;
const SHELL_WORD = /^(do|then|else|elif|if|while|until|!|\{|\}|done|fi)$/;
/** Flags that move a command into another folder, per command. "--x=dir" or "--x dir". Each one is read like a cd for that command only. */
const DIR_FLAGS = {
  git: ['-C', '--git-dir', '--work-tree'], make: ['-C', '--directory'], gmake: ['-C', '--directory'], tar: ['-C', '--directory'], bsdtar: ['-C', '--directory'],
  pnpm: ['-C', '--dir'], npm: ['-C', '--prefix'], yarn: ['--cwd'], bun: ['--cwd'], env: ['-C', '--chdir'], npx: ['--prefix'],
};
// Long flags that mean "work in this folder" for any command, in the --x=dir form (no other reading of that form exists).
const ANY_DIR_FLAG = /^--(cwd|chdir|directory|dir|prefix|work-tree|git-dir)=(.+)$/;

// The folders the guard can read from its own environment. A command that sets one of them itself makes it unreadable again.
const KNOWN_VARS = ['HOME', 'USERPROFILE', 'TMPDIR', 'TMP', 'TEMP'];
const REBINDS = new RegExp('(^|[^A-Za-z0-9_])(' + KNOWN_VARS.join('|') + ')\\s*\\+?=|\\b(export|declare|typeset|local|read|readonly|set|setx|unset)\\b[^;&|\\n]*\\b(' + KNOWN_VARS.join('|') + ')\\b', 'i');
/** locals: plain NAME=value assignments made earlier in the same command line (OUT=dist; mkdir $OUT): they are readable. */
function resolver(home, rebound, locals) {
  const vars = rebound ? {} : { HOME: home, USERPROFILE: home, TMPDIR: process.env.TMPDIR, TMP: process.env.TMP, TEMP: process.env.TEMP };
  const own = locals || {};
  const val = (name, whole) => { const v = vars[String(name).toUpperCase()]; return v ? L.norm(v) : whole; };
  const local = (p) => p.replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (m, n) => (Object.prototype.hasOwnProperty.call(own, n) ? own[n] : m));
  const expand = (p) => L.norm(local(L.norm(p))).replace(/^~(?=\/|$)/, (m) => val('HOME', m)).replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (m, n) => (n === n.toUpperCase() ? val(n, m) : m))
    .replace(/%([A-Za-z_]+)%/g, (m, n) => val(n, m)).replace(/\$env:([A-Za-z_]+)/gi, (m, n) => val(n, m));
  const isAbs = (p) => /^([A-Za-z]:)?\//.test(p);
  const realAbs = (p, base) => L.real(L.clean(path.resolve(base, p)));
  /** One folder: null when it cannot be read. */
  function dir(raw, base) { const p = expand(raw); if (tooDeep(p) || (base && tooDeep(base)) || UNREADABLE.test(p) || GLOB.test(p) || /[{}]/.test(p) || (!isAbs(p) && !base)) return null; return realAbs(p, base); }
  /** One target word -> [{ kind: 'path', abs, folder, glob }] or [{ kind: 'unsure', why }]. A folder means "anything under it". */
  function target(raw, base, redirect) {
    const p = expand(raw);
    if (UNREADABLE.test(p)) return [{ kind: 'unsure', why: 'a variable or command substitution in ' + raw }];
    if (/\{[^{}]*,[^{}]*\}/.test(p)) {
      const alts = M.braces(p);
      if (!alts) return [{ kind: 'unsure', why: 'too many names from the braces in ' + raw }];
      return alts.flatMap((alt) => target(alt, base, redirect));
    }
    if (!isAbs(p) && !base) return [{ kind: 'unsure', why: 'the folder it runs in is not known (' + raw + ')' }];
    if (tooDeep(p) || (base && tooDeep(base))) return [{ kind: 'unsure', why: 'the path is too deep to read (' + raw + ')' }];
    if (GLOB.test(p)) {
      const cut = p.slice(0, p.search(GLOB)).lastIndexOf('/');
      const prefix = cut < 0 ? '.' : p.slice(0, cut) || '/'; const pattern = cut < 0 ? p : p.slice(cut + 1);
      return [{ kind: 'path', abs: realAbs(prefix, base), folder: true, glob: pattern.split('/'), raw }];
    }
    const abs = realAbs(p, base); let folder = false; try { folder = fs.statSync(abs).isDirectory(); } catch (e) { /* new file */ }
    return [{ kind: 'path', abs, folder, raw, redirect: !!redirect }];
  }
  return { dir, target };
}
/** Removes the folder flags of this command; returns the words left and the folders, in order. */
function dirFlags(words) {
  const v = (words[0] || '').replace(/^.*[\\/]/, '').toLowerCase();
  const own = DIR_FLAGS[v] || []; const out = [words[0]]; const dirs = [];
  // git takes its own flags only before the subcommand; -c takes a value that is not a folder.
  let globalOnly = v === 'git';
  for (let i = 1; i < words.length; i++) {
    const a = words[i]; const eq = /^(--[a-z-]+)=(.*)$/.exec(a);
    if (globalOnly && !/^-/.test(a)) globalOnly = false;
    if (v === 'git' && (globalOnly || i === 1) && a === '-c') { i++; continue; }
    if (own.includes(a) && (v !== 'git' || globalOnly) && i + 1 < words.length) { dirs.push(words[++i]); continue; }
    if (own.includes('-C') && /^-C./.test(a) && v !== 'git' && v !== 'env') { dirs.push(a.slice(2)); continue; }
    if (eq && (own.includes(eq[1]) || ANY_DIR_FLAG.test(a))) { dirs.push(eq[2]); continue; }
    out.push(a);
  }
  return { words: out, dirs, verb: v };
}

const base = (w) => String(w || '').replace(/^.*[\\/]/, '');
/** Is this script the kit's installer? The path as written, or with .js added (node runs "install" as install.js), next to workflow/hooks/. */
function kitInstaller(word, cwd, R) {
  const p = R.dir(word, cwd); if (!p) return true; // unreadable path to something named install*: assume the worst
  return [p, p + '.js'].some((f) => { try { return fs.statSync(f).isFile() && fs.existsSync(path.dirname(f) + '/workflow/hooks/agentio-user-hooks.js'); } catch (e) { return false; } });
}
/** A run of the installer that rewrites hooks or settings. Two rules, so a copy or a new name does not slip by:
 *  the kit's own install.js (with or without .js) with any mode but the read-only ones, and any script named install* given
 *  --remove, --home or --cloud. "--home --check" is the check, read-only, unless another mode rides along. */
function installerRun(ws, cwd, R) {
  const v = base(ws[0]).toLowerCase();
  const k = /^(node|nodejs|bun|deno)(\.exe)?$/.test(v) ? ws.findIndex((a, i) => i > 0 && !/^-/.test(a) && a !== 'run') : /[\\/]/.test(ws[0] || '') || /\.[cm]?js$/i.test(ws[0] || '') ? 0 : -1;
  if (k < 0) return false;
  const isKit = /^install/i.test(base(ws[k])) && kitInstaller(ws[k], cwd, R);
  if (!isKit && !/^install/i.test(base(ws[k]))) return false;
  const args = ws.slice(k + 1); const has = (re) => args.some((a) => re.test(a));
  if (has(/^--(remove|cloud)$/)) return true;
  if (has(/^--home$/)) return !has(/^--check$/) || has(/^--(print|chat)$/);
  if (!isKit || has(/^--(check|print|help|chat)$/)) return false;
  return args.length > 0; // no arguments prints the usage
}
/** npx / bunx / npm exec / pnpm dlx / yarn dlx run a tool the guard does not know. Its path arguments (outside the project, checked
 *  by the guard) count as writes. Returns the tool's command line, or null when this is not such a runner. */
function runnerOf(ws) {
  const v = base(ws[0]).toLowerCase(); const sub = (ws[1] || '').toLowerCase();
  if (v === 'npx' || v === 'bunx') return inner(ws)[0];
  if (/^(npm|pnpm|yarn|bun)$/.test(v) && /^(exec|x|dlx)$/.test(sub)) {
    let k = 2; while (k < ws.length && /^-/.test(ws[k]) && ws[k] !== '--') k += /^(-p|--package|-c|--call)$/.test(ws[k]) ? 2 : 1;
    if (ws[k] === '--') k++;
    return ws.slice(k).map(quote).join(' ');
  }
  return null;
}
// A kit hook run by hand gets whatever stdin the agent writes, so a fake "ok", "kit ok", "seal ok" or "/flow reset" would count as
// the user's. Only Claude Code runs them. flow-state.js is the agent's own command and stays runnable.
const HOOK_FILE = /^(flow-turn|flow-proof|flow-guard|agentio-user-hooks)(\.[cm]?js)?$/i;
// Inline code that loads or runs one of them: require("./.claude/hooks/flow-" + "turn"), spawn("node", [".../flow-turn.js"]).
const HOOK_LOAD = new RegExp('\\b(require|import|fork|spawn\\w*|exec\\w*)\\s*\\([^)]*(' + HOOK_TEXT.source + ')', 'i');
const JS_RUN = /^(node|nodejs|bun|deno|tsx|ts-node)(\.exe)?$/i;
const CODE_FLAG = /^(-[a-zA-Z]*[epr]|--(eval|print|require|import|loader|experimental-loader))(=.*)?$/;
/** Folders that hold the live hooks; the guard adds the repo's and the home's own. A renamed copy is known by its bytes. */
const hookDirs = [__dirname]; let sigs = null;
function hookSigs() {
  if (sigs) return sigs; sigs = new Map();
  for (const d of hookDirs) for (const f of ['flow-turn.js', 'flow-proof.js', 'flow-guard.js', 'agentio-user-hooks.js', 'launch.js']) {
    try { const b = fs.readFileSync(d + '/' + f); if (b.length) sigs.set(b.length + ':' + require('crypto').createHash('sha1').update(b).digest('hex'), f); } catch (e) { /* not there */ }
  }
  return sigs;
}
/** The script word is a kit hook under another name or behind a symlink. */
function hookCopy(word, here, R) {
  const p = word && !/^-/.test(word) ? R.dir(word, here) : null; if (!p) return null;
  for (const f of [p, p + '.js']) {
    let st; try { st = fs.statSync(f); } catch (e) { continue; }
    if (!st.isFile() || st.size > 200000) continue;
    if (HOOK_FILE.test(base(f)) || LAUNCHER.test(L.norm(f))) return base(f);
    if (![...hookSigs().keys()].some((k) => k.startsWith(st.size + ':'))) continue;
    const b = fs.readFileSync(f); const hit = hookSigs().get(b.length + ':' + require('crypto').createHash('sha1').update(b).digest('hex'));
    if (hit) return hit + ' (copied to ' + word + ')';
  }
  return null;
}
/** Why this simple command runs a kit hook, or null. */
function hookRun(ws, here, R) {
  const v = base(ws[0]);
  if (HOOK_FILE.test(v) || LAUNCHER.test(ws[0] || '')) return v;
  if (/[\\/]|\.[cm]?js$/i.test(ws[0] || '')) { const c = hookCopy(ws[0], here, R); if (c) return c; }
  if (!JS_RUN.test(v)) return null;
  let script = false; // the first plain word is the script (checked by its bytes too); every word is checked by its name
  for (let i = 1; i < ws.length; i++) {
    const a = ws[i]; const val = a.includes('=') ? a.slice(a.indexOf('=') + 1) : a; const code = CODE_FLAG.test(ws[i - 1] || '') && !ws[i - 1].includes('=');
    if (HOOK_FILE.test(base(val)) || LAUNCHER.test(val)) return base(val);
    const flag = code ? ws[i - 1] : CODE_FLAG.test(a) && a.includes('=') ? a : '';
    const loads = /^-[a-zA-Z]*r$|^--(require|import|loader|experimental-loader)/.test(flag) ? HOOK_TEXT : HOOK_LOAD;
    if (flag && loads.test(val)) return 'inline code that loads the hooks';
    if (!script && !/^-/.test(a) && !code) { script = true; const c = hookCopy(a, here, R); if (c) return c; }
  }
  return null;
}
const PATH_ARG = (a) => !/^-/.test(a) && !/:\/\//.test(a) && !/^@/.test(a) && (/[\\/]/.test(a) || a === '.' || a === '..');
// Words that (re)bind a shell variable from data: after them a local assignment can no longer be trusted.
const BINDERS = /^(read|for|select|mapfile|readarray|getopts|declare|typeset|local|unset|eval|source|\.)$/;

/** Every write of a command line: [{ kind: 'path' | 'unsure' | 'install' | 'git', ... }]. cwd null = the folder is not known. */
function walk(command, base0, home, depth, acc, rebound, oneReading, windowsFirst) {
  // A rebinding anywhere outside also holds inside: env HOME=x sh -c 'echo > ~/y'.
  // A backslash before a plain character is an escape to bash and a separator in a Windows path (cp x D:\a\_temp\.claude):
  // the line is read both ways. The reading of the tool's shell is the command: bash for the Bash tool on every OS (Claude Code runs Git
  // Bash on Windows, which drops the backslash), Windows paths for PowerShell. The other reading is marked alt: the guard checks its
  // writes against what is protected (kit, state, locked tests ...), not against the task's scope.
  if (!acc && !oneReading && WIN_BACKSLASH.test(String(command || ''))) {
    const win = []; win.cds = 0; win.win = true; walk(command, base0, home, depth, win, rebound);
    const bash = walk(command, base0, home, depth, null, rebound, true);
    // Inside a nested interpreter (bash -c, powershell -c, cmd /c, eval, npx ...) the shell is not the tool's: both readings count in full there.
    if (windowsFirst !== null) for (const it of windowsFirst ? bash : win) if (!it.nested) it.alt = true;
    return bash.concat(win);
  }
  const out = acc || []; if (!acc) { out.cds = 0; out.win = false; } const cmd = String(command || ''); const rb = !!rebound || REBINDS.test(cmd);
  if (!cmd.trim()) return out;
  if (cmd.length > MAX_CMD) { out.push({ kind: 'unsure', why: 'the command is too long to read (' + cmd.length + ' characters)' }); return out; }
  if ((depth || 0) > 4) { out.push({ kind: 'unsure', why: 'commands nested too deep' }); return out; }
  const locals = {}; const R = resolver(home, rb, locals);
  let cwd = base0; let prev = base0; const stack = [];
  for (const d of C.dotnetWrites(cmd)) out.push(...(typeof d === 'string' ? R.target(d, cwd) : [{ kind: 'unsure', why: d.unsure }]));
  for (const seg of parse(cmd, out.win)) {
    // Leading assignments and shell keywords (do rm x, then rm x, { rm x; }) are not the command: the next word is.
    let ws = seg.words.slice(); const assigns = [];
    while (ws.length && (/^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(ws[0]) || SHELL_WORD.test(ws[0]))) { if (!SHELL_WORD.test(ws[0])) assigns.push(ws[0]); ws.shift(); }
    if (/^export$/.test(ws[0] || '') && ws.slice(1).every((x) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(x))) { assigns.push(...ws.slice(1)); ws = []; }
    if (!ws.length) for (const a of assigns) { const m = /^([A-Za-z_][A-Za-z0-9_]*)(\+?)=(.*)$/s.exec(a); if (m[2] || /[$\`]/.test(m[3])) delete locals[m[1]]; else locals[m[1]] = m[3]; }
    const v0 = (ws[0] || '').replace(/^.*[\\/]/, '');
    if (BINDERS.test(v0)) for (const k of Object.keys(locals)) delete locals[k];
    if (!ws.length) continue;
    if (/[$\`]/.test(ws[0])) { out.push({ kind: 'unsure', why: 'the command itself is a variable (' + ws[0] + ')' }); continue; }
    // source / . run a script in this shell: allowed like any script file (the seals catch what it changes), but the folder the rest
    // of the line runs in is no longer known.
    if (v0 === 'source' || v0 === '.') { const why = scriptReach(ws[1], cwd, R); if (why) out.push({ kind: 'scriptrun', why }); prev = cwd; cwd = null; continue; }
    const to = ws.slice(1).find((a) => !/^-/.test(a));
    if (/^(cd|chdir|Set-Location|sl|pushd)$/i.test(v0)) {
      if (++out.cds > MAX_CDS) { out.push({ kind: 'unsure', why: 'more than ' + MAX_CDS + ' folder changes' }); return out; }
      if (/^pushd$/i.test(v0)) stack.push(cwd);
      const next = to === undefined ? R.dir('~', cwd) : to === '-' ? prev : R.dir(to, cwd);
      prev = cwd; cwd = next; continue;
    }
    if (/^popd$/i.test(v0)) { prev = cwd; cwd = stack.length ? stack.pop() : null; continue; }
    const d = dirFlags(ws); let here = cwd;
    out.cds += d.dirs.length;
    if (out.cds > MAX_CDS) { out.push({ kind: 'unsure', why: 'more than ' + MAX_CDS + ' folder changes' }); return out; }
    for (const x of d.dirs) here = R.dir(x, here);
    ws = d.words;
    if (d.dirs.length && here === null) { out.push({ kind: 'unsure', why: 'the folder given to ' + d.verb + ' cannot be read' }); continue; }
    const hook = hookRun(ws, here, R);
    if (hook) { out.push({ kind: 'hookrun', why: hook }); continue; }
    if (installerRun(ws, here, R)) { out.push({ kind: 'install' }); continue; }
    const script = scriptRun(ws, here, R, kitInstaller);
    if (script) { out.push({ kind: 'scriptrun', why: script }); continue; }
    const redirs = seg.redirs;
    const tool = runnerOf(ws);
    if (tool !== null) {
      nested(out, () => walk(tool, here, home, (depth || 0) + 1, out, rb));
      for (const a of ws.slice(1)) if (PATH_ARG(a)) for (const t of R.target(a, here)) out.push(Object.assign(t, { viaTool: true }));
      for (const t of redirs.filter((x) => !NULLS.test(x))) out.push(...R.target(t, here, true));
      continue;
    }
    if (SHELLS.test(v0) && !ws.slice(1).some((a) => /^-[a-z]*c$/i.test(a)) && ws.slice(1).some((a) => !/^-/.test(a))) {
      // bash run.sh: a script file, read above like ./run.sh and node x.js. Only its redirects are known writes.
      for (const t of redirs.filter((x) => !NULLS.test(x))) out.push(...R.target(t, here, true));
      continue;
    }
    if (SHELL_WRAP.test(v0)) {
      const sub = inner(ws);
      if (sub === null) { out.push({ kind: 'unsure', why: v0 + ' runs another program whose writes cannot be read' }); continue; }
      for (const c of sub) nested(out, () => walk(c, here, home, (depth || 0) + 1, out, rb));
      for (const t of redirs.filter((x) => !NULLS.test(x))) out.push(...R.target(t, here, true));
      if (!/^find$/i.test(v0)) continue;
    }
    const exists = (p) => { const t = here && !UNREADABLE.test(p) ? R.target(p, here)[0] : null; return !!(t && t.abs && fs.existsSync(t.abs)); };
    const targets = writes({ words: ws, redirs }, exists);
    if (targets === null) { out.push({ kind: 'unsure', why: 'an inline script (' + v0 + ') writes files' }); continue; }
    if (/^g?make$/i.test(d.verb) && d.dirs.length) targets.push('.'); // make -C runs recipes that write anywhere in that folder
    for (const t0 of targets) {
      const t = typeof t0 === 'string' ? { path: t0 } : t0;
      if (t.unsure) { out.push({ kind: 'unsure', why: t.unsure }); continue; }
      if (t.git) { out.push(here ? { kind: 'git', sub: t.git, discard: !!t.discard, abs: gitRoot(here) } : { kind: 'unsure', why: 'the folder git runs in is not known' }); continue; }
      if (t.path === '__UNKNOWN_ARGS__') { out.push({ kind: 'unsure', why: 'it writes to files it reads from its input (xargs or find)' }); continue; }
      const extra = { gitSub: t.gitSub, mkdir: !!t.mkdir, pkg: !!t.pkg, rm: /^(rm|unlink|del|erase|remove-item|ri)$/i.test(d.verb) };
      if (t.path === '.') { out.push(here ? Object.assign({ kind: 'path', abs: here, folder: true, raw: '.', whole: true }, extra) : { kind: 'unsure', why: 'the folder it runs in is not known' }); continue; }
      for (const r of R.target(t.path, here, t.redirect || redirs.includes(t.path))) out.push(Object.assign(r, r.kind === 'path' ? extra : {}));
    }
  }
  return out;
}
/** The work tree git acts on: the nearest folder up with a .git, else the folder itself. */
function gitRoot(dir) {
  for (let d = dir; ;) { if (fs.existsSync(d + '/.git')) return d; const up = L.norm(path.dirname(d)); if (up === d) return dir; d = up; }
}
/** A file tool's path (Edit, Write ...): taken as written, only ~ expanded, symlinks resolved. */
function fileTarget(file, base1, home) {
  const p = L.norm(file).replace(/^~(?=\/|$)/, home);
  return { kind: 'path', abs: L.real(L.clean(path.resolve(base1, p))), folder: false, raw: file };
}
/** Does write w reach path p? Inside it (p is w or under w's folder, matching its glob) or p is w itself. Linear glob match. */
function reaches(w, p) {
  const r = L.rel(w.abs, p);
  if (r === null) return false;
  if (r === '') return true;
  if (!w.folder) return false;
  if (!w.glob) return true;
  // Segment by segment: "x*" reaches x1/a but not y/a; "**" reaches anything below.
  const segs = r.split('/');
  for (let i = 0; i < Math.min(segs.length, w.glob.length); i++) { if (w.glob[i] === '**') return true; if (!M.segMatch(w.glob[i], segs[i], process.platform === 'win32')) return false; }
  return true;
}
/** The writes of one tool call: the Bash tool reads backslashes as bash does first, PowerShell as Windows paths first; the other reading
 *  only blocks (alt), except inside a nested interpreter and for an unknown tool, where both count in full. */
// Any other tool with a command (a missing or unknown tool_name) has no known shell: both readings count in full (null).
const walkFor = (tool, command, base0, home) => walk(command, base0, home, 0, null, false, false, tool === 'Bash' ? false : tool === 'PowerShell' ? true : null);
/** Marks the writes a nested interpreter adds to out. */
function nested(out, run) { const n = out.length; run(); for (let k = n; k < out.length; k++) out[k].nested = true; }
module.exports = { walk, walkFor, fileTarget, reaches, dirFlags, hookDirs, trusted };
