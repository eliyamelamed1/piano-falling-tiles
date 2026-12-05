'use strict';
// The shell command parser of flow-guard: splits a command line and unwraps wrappers. Pure functions, no project state.
// What each verb writes lives in flow-cmds.js.
const C = require('./flow-cmds');
// A backslash before one of these is a Windows path separator in the win reading; before a shell character it still escapes.
const WIN_LITERAL = /[^\s'"$`\\;&|<>(){}*?[\]!#]/;
// Inside double quotes bash lets a backslash escape only these; before anything else it stays.
const DQ_ESCAPED = /[$`"\\\n]/;
/** Splits a command line into segments (; && || | and newlines), each a list of words, plus redirect targets. Quotes respected. */
// "< file" and "<<EOF" feed input: that word is read, never written, so it is dropped (it is neither an argument nor a target).
// Two readings of a backslash. Default: bash's own rules (unquoted, it escapes the next character and \<newline> joins lines; in double
// quotes it escapes only $ ` " \ and newline; in single quotes it is literal). win: an unquoted backslash before a plain character stays,
// the Windows-path reading (D:\a\_temp\.claude). flow-walk checks both readings when they differ.
function parse(cmd, win) {
  const segs = []; let words = []; let redirs = []; let w = ''; let has = false; let q = null; let redirNext = false; let inputNext = false;
  const endWord = () => { if (has) { if (redirNext) { redirs.push(w); redirNext = false; } else if (inputNext) inputNext = false; else words.push(w); } w = ''; has = false; };
  const endSeg = () => { endWord(); if (words.length || redirs.length) segs.push({ words, redirs }); words = []; redirs = []; inputNext = false; };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (q) { if (c === q) q = null; else if (c === '\\' && q === '"' && i + 1 < cmd.length && DQ_ESCAPED.test(cmd[i + 1])) { if (cmd[++i] !== '\n') w += cmd[i]; } else w += c; continue; }
    if (c === '"' || c === "'") { q = c; has = true; continue; }
    if (c === '\\' && cmd[i + 1] === '\n') { i++; continue; } // line continuation: both characters go
    if (c === '\\' && i + 1 < cmd.length && !(win && WIN_LITERAL.test(cmd[i + 1]))) { w += cmd[++i]; has = true; continue; }
    if (c === ' ' || c === '\t') { endWord(); continue; }
    if (c === ';' || c === '\n' || c === '|' || c === '&' || c === '(' || c === ')') {
      if (c === '&' && (w === '2' || w === '1') && cmd[i - 1] === '>') { w += c; continue; }
      endSeg(); if ((c === '|' || c === '&') && cmd[i + 1] === c) i++; continue;
    }
    if (c === '>') {
      if (/^[0-9]?$/.test(w) && !has || /^[0-9]$/.test(w)) { w = ''; has = false; } else endWord();
      if (cmd[i + 1] === '>' || cmd[i + 1] === '|') i++; // >> appends, >| overwrites: both write the next word
      if (cmd[i + 1] === '&') { i++; while (/[0-9-]/.test(cmd[i + 1] || '')) i++; continue; } // >&1, 2>&1: not a file
      redirNext = true; continue;
    }
    if (c === '<') { endWord(); while (cmd[i + 1] === '<' || cmd[i + 1] === '-') i++; if (cmd[i + 1] === '&') { i++; while (/[0-9-]/.test(cmd[i + 1] || '')) i++; continue; } inputNext = true; continue; }
    w += c; has = true;
  }
  endSeg();
  return segs;
}
/** Quotes a word again when it holds spaces, so joining words and parsing them again gives the same words. */
const quote = (w) => (/[\s;&|<>()]/.test(w) ? "'" + w.replace(/'/g, "'\\''") + "'" : w);
// Wrapper flags that take a value (sudo -u root, nice -n 5): the value is not the inner command.
const WRAP_VALUE = { sudo: /^-[ugpCDhrtU]$/, nice: /^-n$/, env: /^-[uS]$/ };
const SHELL_WRAP = /^(bash|sh|zsh|dash|ksh|fish|cmd|cmd\.exe|powershell|powershell\.exe|pwsh|pwsh\.exe|eval|wsl|su|sudo|env|nohup|time|timeout|nice|npx|xargs|find|parallel|watch|exec|command|builtin|start|Invoke-Expression|iex|Start-Process|bunx)$/i;
/** The inner command of a wrapper: bash -c "X", cmd /c X, powershell -c X, eval X, sudo X, xargs rm, find ... -exec X ;  */
function inner(words) {
  const v = (words[0] || '').replace(/^.*[\\/]/, '').toLowerCase();
  const rest = words.slice(1);
  if (/^(bash|sh|zsh|dash|ksh|fish|su)$/.test(v)) { const k = rest.findIndex((a) => /^-[a-z]*c$/.test(a)); return k >= 0 ? [rest.slice(k + 1).join(' ')] : null; }
  if (/^cmd(\.exe)?$/.test(v)) { const k = rest.findIndex((a) => /^\/[ck]$/i.test(a)); return k >= 0 ? [rest.slice(k + 1).join(' ')] : null; }
  if (/^(powershell|pwsh)(\.exe)?$/.test(v)) { const k = rest.findIndex((a) => /^-(c|command|encodedcommand|ec|file|f)$/i.test(a)); if (k >= 0 && /^-(e|ec|encodedcommand)/i.test(rest[k])) return null; return k >= 0 ? [rest.slice(k + 1).join(' ')] : null; }
  if (v === 'eval' || v === 'invoke-expression' || v === 'iex') return [rest.join(' ')];
  // Only the wrapper's own leading flags go: the inner command keeps its flags (env sh -c 'x' must stay sh -c 'x').
  if (/^(sudo|env|nohup|time|nice|exec|command|builtin|wsl|start)$/.test(v)) { const valued = WRAP_VALUE[v] || /^$/; const k = rest.findIndex((a, i) => !(/^-/.test(a) || (i > 0 && valued.test(rest[i - 1])) || (/^[A-Za-z_]+=/.test(a) && v === 'env'))); return [k < 0 ? '' : rest.slice(k).map(quote).join(' ')]; }
  if (v === 'timeout') return [rest.filter((a) => !/^-/.test(a)).slice(1).join(' ')];
  if (v === 'xargs' || v === 'parallel' || v === 'watch') { const cmdStart = rest.findIndex((a) => !/^-/.test(a)); return cmdStart >= 0 ? [rest.slice(cmdStart).join(' ') + ' __UNKNOWN_ARGS__'] : null; }
  if (v === 'find') {
    if (rest.some((a) => /^-(delete|fprint|fprintf|fls)$/.test(a))) return null;
    const k = rest.findIndex((a) => /^-(exec|execdir|ok|okdir)$/.test(a)); return k >= 0 ? [rest.slice(k + 1).filter((a) => a !== ';' && a !== '+').join(' ').replace(/\{\}/g, '__UNKNOWN_ARGS__')] : [];
  }
  // npx/bunx: the tool's own flags stay (npx prettier --write x); only npx's flags before the tool go.
  if (v === 'npx' || v === 'bunx') { let k = 0; while (k < rest.length && /^-/.test(rest[k])) k += /^(-p|--package)$/.test(rest[k]) ? 2 : 1; return [rest.slice(k).map(quote).join(' ')]; }
  if (v === 'start-process') return null;
  return [];
}

module.exports = { parse, writes: C.writes, inner, quote, SHELL_WRAP, FS_WRITE_CALL: C.FS_WRITE_CALL, NULLS: C.NULLS };
