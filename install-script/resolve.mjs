// Find what each command really is: strip sudo, env, wrapper functions and $VAR heads. Follow text that go into a shell.
import { decodeEscapes, parseScript } from "./parse.mjs";

const VARIABLE_HEAD = /^\$\{?([A-Za-z_]\w*|[@*])(?:\[[@*\d]+\])?\}?$/;
const VARIABLES = /\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/g;
const ADMIN = new Set(["sudo", "doas", "pkexec"]);
const DECLARE = new Set(["local", "export", "readonly", "declare", "typeset"]);
// Value = flags that eat next word.
const WRAPPERS = { command: "", builtin: "", exec: "a", nohup: "", nice: "n", ionice: "cn", time: "", timeout: "ks", stdbuf: "", setsid: "", caffeinate: "", xargs: "InLPsdE", env: "uS", noglob: "" };
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "ash"]);
const INTERPRETERS = /^(?:python[\d.]*|perl|ruby|node|php|osascript)$/;
const DOWNLOADERS = new Set(["curl", "wget", "aria2c", "fetch", "lwp-download"]);
const MAX_NEST = 3;
const MAX_LOOK = 200; // how many commands of a { } block to look in when it is piped
const MAX_VALUE = 300;

export const isShell = (name) => SHELLS.has(name);
export const isInterpreter = (name) => SHELLS.has(name) || INTERPRETERS.test(name);
const isFlag = (word) => word.text.startsWith("-") && word.text !== "-";
export const targetName = (text) => text.replace(/^\.\//, "").replace(/\$\{(\w+)\}/g, "$$$1");

const baseName = (text) => (text.length < 500 ? text.slice(text.lastIndexOf("/") + 1) : text);

function dropFlags(words, takesValue) {
  let at = 0;
  while (at < words.length && isFlag(words[at])) {
    const flag = words[at].text;
    at += flag.length === 2 && takesValue.includes(flag[1]) ? 2 : 1;
    if (flag === "--") break;
  }
  return words.slice(at);
}

/** All known values of script variables. Only plain text values are used. */
class Values {
  constructor() { this.words = new Map(); }
  add(name, word) {
    if (!this.words.has(name)) this.words.set(name, []);
    if (this.words.get(name).length < 20) this.words.get(name).push(word);
  }
  of(name) { return this.words.get(name) ?? []; }
  plain(name) {
    return this.of(name).filter((word) => !word.subs.length && word.text && word.text.length <= MAX_VALUE).map((word) => word.text);
  }
  /** Put value in when there is only one it can be. */
  expand(text) {
    if (!text.includes("$") || text.length > 2000) return text;
    return text.replace(VARIABLES, (all, a, b) => {
      const known = new Set(this.of(a ?? b).map((word) => (word.subs.length ? "$()" : word.text)));
      const [value] = known;
      return known.size === 1 && value && value.length <= MAX_VALUE && !value.includes("$()") ? value : all;
    });
  }
}

/** Function that run its own arguments, like ensure() { "$@" || exit 1; } */
function runnersOf(commands) {
  const names = new Set();
  for (const { fn, words } of commands) {
    if (!fn || !words.length) continue;
    const isAdminHelper = /sudo|as_?root/i.test(fn) && words.some((word) => /\$\{?(?:@|\*|args\[@\])/.test(word.text));
    const first = words[0].text === "$@" ? words[0] : words.slice(1).find((word) => !isFlag(word));
    const isPass = first === words[0] || baseName(words[0].text) in WRAPPERS || ADMIN.has(baseName(words[0].text));
    if (isAdminHelper || (isPass && first?.text === "$@")) names.add(fn);
  }
  return names;
}

function openVariable(name, script) {
  const values = script.values.plain(name);
  const value = values.find((text) => /\b(?:sudo|doas)\b/.test(text)) ?? values[0];
  return value ? value.trim().split(/\s+/) : null;
}

function unwrapOnce(state, script) {
  const [head, ...rest] = state.words;
  const variable = VARIABLE_HEAD.exec(head.text);
  if (variable) {
    const parts = openVariable(variable[1], script);
    if (parts) return { ...state, words: [...parts.map((text) => ({ ...head, text, subs: [] })), ...rest] };
    return /sudo/i.test(variable[1]) && rest.length ? { ...state, isAdmin: true, words: rest } : null;
  }
  const name = baseName(head.text);
  if (ADMIN.has(name)) {
    const words = dropFlags(rest, "ughpCRTD");
    return { isAdmin: true, words, last: name };
  }
  // command -v curl only ask where curl is. It does not run curl.
  if (name === "command" && /^-[vV]$/.test(rest[0]?.text ?? "")) return null;
  if (Object.hasOwn(WRAPPERS, name) && rest.length) {
    const words = dropFlags(rest, WRAPPERS[name]);
    while (words.length && (name === "env" ? /^\w+=/ : name === "timeout" ? /^\d/ : /^$/).test(words[0].text)) words.shift();
    return words.length ? { ...state, words } : null;
  }
  if (!script.runners.has(name) || !rest.length) return null;
  const words = rest.slice(/^\d+$/.test(rest[0].text) ? 1 : 0);
  return words.length ? { ...state, isAdmin: state.isAdmin || /sudo|as_?root/i.test(name), words } : null;
}

function resolve(command, script) {
  let state = { words: command.words, isAdmin: false, last: "" };
  for (let round = 0; round < 8 && state.words.length; round += 1) {
    const next = unwrapOnce(state, script);
    if (!next) break;
    state = next;
  }
  const [head, ...args] = state.words;
  const values = args.map((word) => script.values.expand(word.text));
  const name = head ? baseName(head.text) : state.last;
  Object.assign(command, { name, head: head?.text ?? "", args, values, argText: values.join(" "), isAdmin: state.isAdmin, isOwn: script.functions.has(name) });
}

function upstream(command) {
  const list = [];
  for (let at = command.from; at && list.length < 20; at = at.from) list.push(at);
  return list;
}

const groupOf = ({ group }) => (group ? group.list.slice(group.from, Math.min(group.to, group.from + MAX_LOOK)) : []);

/** Shell that read its program from pipe: `| bash`, `| sh -s arg`. `| python3 -c ..` does not. */
export function readsProgramFromPipe({ name, args, isOwn }) {
  if (!isInterpreter(name) || isOwn) return false;
  if (!isShell(name)) return args.length === 0 || args[0].text === "-";
  const first = args.findIndex((word) => !isFlag(word));
  const flags = args.slice(0, first === -1 ? undefined : first).map((word) => word.text);
  if (flags.some((flag) => /^-[a-z]*c$/.test(flag))) return false;
  return first === -1 || flags.some((flag) => /^-[a-z]*s$/.test(flag) || flag === "--") || /^(?:-|\/dev\/stdin)$/.test(args[first].text);
}

/** Text given to a shell as code: sh -c '..', eval '..', trap '..', echo '..' | sh, sh <<EOF. */
function innerScripts(command) {
  const { name, args, heredoc, here, redirects } = command;
  const found = [];
  if (isShell(name) || name === "su") {
    const at = args.findIndex((word) => /^-[a-z]*c$/.test(word.text));
    const code = at === -1 ? null : args.slice(at + 1).find((word) => !isFlag(word));
    if (code) found.push(code);
  }
  if (name === "eval") found.push({ text: args.map((word) => word.text).join(" "), line: command.line });
  if (name === "trap" && args[0] && !isFlag(args[0])) found.push(args[0]);
  const readsPipe = readsProgramFromPipe(command) && isShell(name);
  const feeds = [command, ...upstream(command)];
  if (readsPipe || name === "ssh") for (const feed of feeds) if (feed.heredoc) found.push(feed.heredoc);
  if (heredoc && redirects.some(({ target }) => /\.sh$/.test(target.text))) found.push(heredoc);
  if (!readsPipe) return found;
  if (here) found.push(here);
  const source = command.from;
  if (source && /^(?:echo|printf)$/.test(source.name)) {
    const text = source.args.filter((word) => !isFlag(word)).map((word) => decodeEscapes(word.text).text).join(" ");
    found.push({ text, line: source.line });
  }
  return found;
}

function collectValues(commands, values) {
  for (const { assigns, words } of commands) {
    for (const { name, value } of assigns) values.add(name, value);
    if (words[0]?.text === "for" && words[1]) for (const word of words.slice(3, 23)) values.add(words[1].text, word);
    if (!DECLARE.has(words[0]?.text)) continue;
    for (const word of words.slice(1)) {
      const assign = /^([A-Za-z_]\w*)\+?=/.exec(word.text);
      if (assign) values.add(assign[1], { ...word, text: word.text.slice(assign[0].length) });
    }
  }
}

/** Does this command, or something inside it, match? Look also in functions it calls. */
function matcher(test, functionNames) {
  const inWord = (word, script, depth) => word.subs.some((command) => check(command, script, depth + 1))
    || (depth < 2 && [...word.text.slice(0, 2000).matchAll(VARIABLES)].some((match) =>
      script.values.of(match[1] ?? match[2]).some((value) => value.subs.some((command) => check(command, script, depth + 1)))));
  const check = (command, script, depth = 0) => {
    if (depth > 4) return false;
    if (test(command)) return true;
    if (command.isOwn && functionNames.has(command.name)) return true;
    return groupOf(command).some((inner) => check(inner, script, depth + 1));
  };
  return { check, inWord: (word, script) => inWord(word, script, 0) };
}

function functionsWith(commands, test) {
  const names = new Set();
  for (let round = 0; round < 2; round += 1) {
    for (const command of commands) if (command.fn && (test(command) || (command.isOwn && names.has(command.name)))) names.add(command.fn);
  }
  return names;
}

const isDownload = ({ name, args, isOwn }) => DOWNLOADERS.has(name) && !(isOwn && name === "fetch") && args.some((word) => !isFlag(word));
const isDecode = ({ name, argText }) => (/^g?base(?:64|32)$/.test(name) && /(?:^| )(?:-[a-z]*[dD]|--decode)\b/.test(argText))
  || (name === "xxd" && /(?:^| )-[a-z]*r/.test(argText))
  || (name === "openssl" && /^(?:enc|base64|aes)/.test(argText) && /(?:^| )-d\b/.test(argText));

function addMatchers(script) {
  const { commands } = script;
  const network = matcher(isDownload, functionsWith(commands, isDownload));
  const decode = matcher(isDecode, functionsWith(commands, isDecode));
  const cleared = { ...script, upstream };
  return Object.assign(cleared, {
    isDownload,
    isDecode,
    isNetwork: (command) => network.check(command, script),
    wordFromNetwork: (word) => network.inWord(word, script),
    isDecoded: (command) => decode.check(command, script),
    wordDecoded: (word) => decode.inWord(word, script),
  });
}

/** Whole script as resolved commands plus what is known about it. */
export function readCommands(text) {
  const top = parseScript(text);
  const script = { text, commands: [], functions: top.functions, values: new Values(), runners: new Set(), lostAt: top.lostAt, outer: top.outer };
  let batch = top.commands;
  for (let depth = 0; depth <= MAX_NEST && batch.length; depth += 1) {
    collectValues(batch, script.values);
    if (depth === 0) script.runners = runnersOf(batch);
    for (const command of batch) resolve(command, script);
    for (const command of batch) script.commands.push(command);
    const next = [];
    for (const command of batch) {
      for (const inner of innerScripts(command)) {
        for (const found of parseScript(inner.text, inner.line).commands) next.push(Object.assign(found, { fn: found.fn ?? command.fn, isNested: true }));
      }
    }
    batch = next;
  }
  return addMatchers(script);
}
