// Cut shell text into commands: words, quotes, pipes, heredocs, comments, line numbers.
// ponytail: this reader know common sh, bash and zsh grammar, not all of it. No alias, no zsh glob flags,
// no arithmetic side effects. Need more? Put real parser (tree-sitter-bash wasm) here, keep same output.

const BLANK = /(?:[ \t]|\\\n)+/y;
const PLAIN = /[^ \t\n\\'"$`;&|<>()]+/y;
const REDIRECT = /(?:\d{0,3}(?:<<<|<<-|<<|>>|>\||>&|<&|<>|<(?!\()|>(?!\())|&>>?)/y;
const SEPARATOR = /\|&|\|\||&&|;;&|;;|;&|[;&|)]/y;
const VARIABLE = /\$(?:\w+|[@*#?$!-])?/y;
const ASSIGN = /^([A-Za-z_]\w*)(?:\[[^\]]*\])?\+?=/;
const SKIP_WORDS = new Set(["then", "else", "elif", "do", "!", "time"]);
const OPENERS = new Set(["{", "if", "while", "until"]);
const CLOSERS = new Set(["}", "fi", "done", "esac"]);
const MAX_DEPTH = 60; // deep nest from bad paste must not blow stack
const MAX_RESTARTS = 5;

const newWord = (start) => ({ text: "", quoted: false, subs: [], start, line: 0, isProcess: false, isEscaped: false });

/** Copy without spread: spread of very long list blow stack. */
const append = (target, items) => { for (const item of items) target.push(item); };

/** Text of $'..' or printf after escapes are read. count = printable letters that were written as codes. */
export function decodeEscapes(raw) {
  let count = 0;
  const text = raw.replace(/\\(?:x([0-9a-fA-F]{1,2})|0?([0-7]{2,3})|([nrt\\'"]))/g, (all, hex, octal, simple) => {
    if (simple) return { n: "\n", r: "\r", t: "\t" }[simple] ?? simple;
    const letter = String.fromCharCode(hex ? parseInt(hex, 16) : parseInt(octal, 8));
    if (letter >= " " && letter <= "~") count += 1;
    return letter;
  });
  return { text, count };
}

class Reader {
  constructor(text, { from = 0, baseLine = 1, depth = 0 } = {}) {
    Object.assign(this, { s: text, i: from, baseLine, depth });
    Object.assign(this, { all: [], functions: new Set(), pending: [], blocks: [], fnName: null, nextFn: null, openAt: Infinity });
    this.starts = [0];
    for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) this.starts.push(at + 1);
  }

  eat(regex) {
    regex.lastIndex = this.i;
    const match = regex.exec(this.s);
    if (match) this.i = regex.lastIndex;
    return match;
  }

  rowOf(position) {
    let low = 0;
    let high = this.starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.starts[middle] <= position) low = middle; else high = middle - 1;
    }
    return low;
  }

  lineAt(position) { return this.baseLine + this.rowOf(position); }
  unclosed(position) { this.openAt = Math.min(this.openAt, position); }

  comment() {
    const end = this.s.indexOf("\n", this.i);
    this.i = end === -1 ? this.s.length : end;
  }

  newline() {
    this.i += 1;
    if (this.pending.length) this.heredocs();
  }

  /** Commands until close mark. Pipe neighbours know each other by from and to. */
  list(close, openedAt) {
    const out = [];
    const saved = { blocks: this.blocks, fnName: this.fnName };
    this.blocks = [];
    let previous = null;
    let isPiped = false;
    let isClosed = !close;
    while (this.i < this.s.length) {
      this.eat(BLANK);
      const c = this.s[this.i];
      if (c === undefined) break;
      if (c === close) { this.i += 1; isClosed = true; break; }
      if (c === "\n") { this.newline(); continue; }
      if (c === "#") { this.comment(); continue; }
      const separator = this.separator();
      if (separator) { isPiped = separator === "|" || separator === "|&"; continue; }
      const command = c === "(" ? this.subshell(out) : this.simple(close, out);
      if (!command) continue;
      if (isPiped && previous) { command.from = previous; previous.to = command; }
      previous = command;
      isPiped = false;
    }
    if (!isClosed) this.unclosed(openedAt);
    Object.assign(this, saved);
    return out;
  }

  separator() {
    if (this.s[this.i] === "&" && this.s[this.i + 1] === ">") return null;
    const match = this.eat(SEPARATOR);
    if (!match) return null;
    const isCaseEnd = match[0].startsWith(";;") || match[0] === ";&";
    if (isCaseEnd && this.blocks.at(-1)?.kind === "case") this.casePattern();
    return match[0];
  }

  /** `foo|bar)` in case block is a pattern, not a pipe. */
  casePattern() {
    while (this.i < this.s.length) {
      this.eat(BLANK);
      if (this.s[this.i] === "\n") this.newline();
      else if (this.s[this.i] === "#") this.comment();
      else break;
    }
    if (/^esac\b/.test(this.s.slice(this.i, this.i + 5))) return;
    if (this.s[this.i] === "(") this.i += 1;
    while (this.i < this.s.length && this.s[this.i] !== "\n") {
      this.eat(BLANK);
      const before = this.i;
      if (this.s[before] === ")") { this.i += 1; return; }
      this.word();
      if (this.i === before && this.s[before] !== "\n") this.i += 1;
    }
  }

  substitution(close, openedAt) {
    if (this.depth >= MAX_DEPTH) return [];
    this.depth += 1;
    const commands = this.list(close, openedAt);
    this.depth -= 1;
    return commands;
  }

  subshell(out) {
    const start = this.i;
    if (this.s[start + 1] === "(" && this.arithmetic(newWord(start))) return null;
    const command = this.newCommand(start);
    this.openBlock("(", out);
    this.i = start + 1;
    const inner = this.substitution(")", start);
    this.closeBlock();
    command.group = { list: inner, from: 0, to: inner.length };
    while (this.eat(BLANK) || this.redirect(command));
    return this.finish(command, out);
  }

  newCommand(start) {
    return { words: [], assigns: [], redirects: [], heredoc: null, here: null, group: null, from: null, to: null, fn: this.fnName, start };
  }

  finish(command, out) {
    const { words, assigns, redirects, heredoc, group, start } = command;
    if (!words.length && !assigns.length && !redirects.length && !heredoc && !group) return null;
    const row = this.rowOf(start);
    Object.assign(command, { line: this.baseLine + row, column: start - this.starts[row], endLine: this.lineAt(Math.max(start, this.i - 1)) });
    out.push(command);
    this.all.push(command);
    return command;
  }

  openBlock(kind, out) {
    this.blocks.push({ kind, from: out.length, fnName: this.fnName });
    if (!this.nextFn) return;
    this.fnName = this.nextFn;
    this.functions.add(this.nextFn);
    this.nextFn = null;
  }

  closeBlock() {
    const block = this.blocks.pop();
    if (block) this.fnName = block.fnName;
    return block;
  }

  /** One command: assigns, words, redirects. Return null when only grammar words were eaten. */
  simple(close, out) {
    const command = this.newCommand(this.i);
    while (this.i < this.s.length) {
      this.eat(BLANK);
      const c = this.s[this.i];
      if (c === undefined || c === "\n" || c === close) break;
      if (c === "#") { this.comment(); break; }
      if (this.redirect(command)) continue;
      if (";&|)".includes(c)) break;
      if (c === "(") {
        if (this.definition(command)) return null;
        if (!command.words.length) break;
        if (this.s[this.i + 1] !== "(" || !this.arithmetic(newWord(this.i))) this.i += 1;
        continue;
      }
      const word = this.word(close);
      if (!command.words.length && this.keyword(word, command, out)) continue;
      this.addWord(command, word);
    }
    return this.finish(command, out);
  }

  addWord(command, word) {
    if (!command.words.length && !command.assigns.length) command.start = word.start;
    const assign = command.words.length ? null : ASSIGN.exec(word.text);
    if (assign) command.assigns.push({ name: assign[1], value: { ...word, text: word.text.slice(assign[0].length) } });
    else command.words.push(word);
  }

  definition(command) {
    if (command.words.length !== 1 || !this.eat(/\([ \t]*\)/y)) return false;
    this.nextFn = command.words[0].text;
    return true;
  }

  /** Grammar word at command start. True = eaten here. */
  keyword(word, command, out) {
    const { text } = word;
    if (word.quoted) return false;
    if (SKIP_WORDS.has(text)) return true;
    if (OPENERS.has(text)) { this.openBlock(text, out); return true; }
    if (CLOSERS.has(text)) {
      const block = this.closeBlock();
      command.start = word.start;
      command.group = { list: out, from: block?.from ?? out.length, to: out.length };
      return true;
    }
    if (text === "for" || text === "select") { this.openBlock(text, out); return false; }
    if (text === "[[") { this.condition(); return false; }
    if (text === "case") { this.openBlock("case", out); this.caseHead(); return true; }
    if (text !== "function") return false;
    this.eat(BLANK);
    this.nextFn = this.word().text;
    this.eat(/[ \t]*\([ \t]*\)/y);
    return true;
  }

  caseHead() {
    this.eat(BLANK);
    this.word();
    this.eat(/(?:[ \t\n]|\\\n)*in(?=[ \t\n])/y);
    this.casePattern();
  }

  /** Inside [[ ]] the marks < > | ( ) are tests, not redirect or pipe. */
  condition() {
    while (this.i < this.s.length) {
      this.eat(BLANK);
      const before = this.i;
      if (this.s.startsWith("]]", before)) { this.i += 2; return; }
      if (this.s[before] === ";") return;
      if (this.s[before] === "\n") { this.newline(); continue; }
      this.word();
      if (this.i === before) this.i += 1;
    }
  }

  redirect(command) {
    const match = this.eat(REDIRECT);
    if (!match) return false;
    const position = this.i;
    const op = match[0].replace(/^\d+/, "");
    this.eat(BLANK);
    const target = this.word();
    if (op === "<<<") command.here = target;
    else if (op.startsWith("<<")) this.pending.push({ command, end: target.text, isQuoted: target.quoted, isTabbed: op === "<<-", position });
    else command.redirects.push({ op, target });
    return true;
  }

  heredocs() {
    for (const { command, end, isQuoted, isTabbed, position } of this.pending.splice(0)) {
      const from = this.i;
      let bodyEnd = -1;
      while (this.i < this.s.length && bodyEnd === -1) {
        const next = this.s.indexOf("\n", this.i);
        const row = this.s.slice(this.i, next === -1 ? undefined : next);
        if ((isTabbed ? row.replace(/^\t+/, "") : row) === end) bodyEnd = this.i;
        this.i = next === -1 ? this.s.length : next + 1;
      }
      if (bodyEnd === -1) this.unclosed(position);
      const text = this.s.slice(from, bodyEnd === -1 ? undefined : bodyEnd);
      command.heredoc = { text, line: this.lineAt(from) };
      if (!isQuoted) this.bodySubstitutions(command.heredoc);
    }
  }

  /** Printed heredoc still run $(..) inside it. */
  bodySubstitutions({ text, line }) {
    if (this.depth >= MAX_DEPTH) return;
    const reader = new Reader(text, { baseLine: line, depth: this.depth + 1 });
    reader.fnName = this.fnName;
    const word = newWord(0);
    while (reader.i < text.length) {
      if (reader.eat(/[^\\$`]+/y)) continue;
      if (text[reader.i] === "\\") reader.i += 2;
      else if (text[reader.i] === "$") reader.dollar(word, true);
      else reader.backtick(word);
    }
    append(this.all, reader.all);
  }

  word(close) {
    const word = newWord(this.i);
    while (this.i < this.s.length) {
      const plain = this.eat(PLAIN);
      if (plain) { word.text += plain[0]; continue; }
      const c = this.s[this.i];
      if (c === "`" && close === "`") break;
      if ("\\'\"$`".includes(c)) this.special(word, c);
      else if ((c === "<" || c === ">") && this.s[this.i + 1] === "(") this.process(word, c);
      else if (c !== "(" || !this.wordParen(word)) break;
    }
    word.line = this.lineAt(word.start);
    return word;
  }

  special(word, c) {
    if (c === "$") return this.dollar(word, false);
    if (c === "`") return this.backtick(word);
    word.quoted = true;
    if (c === '"') return this.doubleQuote(word);
    if (c === "\\") {
      if (this.s[this.i + 1] !== "\n") word.text += this.s[this.i + 1] ?? "";
      this.i += 2;
      return undefined;
    }
    const end = this.s.indexOf("'", this.i + 1);
    if (end === -1) this.unclosed(this.i);
    word.text += this.s.slice(this.i + 1, end === -1 ? undefined : end);
    this.i = end === -1 ? this.s.length : end + 1;
    return undefined;
  }

  process(word, mark) {
    const start = this.i;
    this.i += 2;
    word.isProcess = true;
    word.text += `${mark}()`;
    append(word.subs, this.substitution(")", start));
  }

  /** name=(a b) is array. @(a|b) is glob. Other ( end the word. */
  wordParen(word) {
    if (/^[A-Za-z_]\w*\+?=$/.test(word.text.slice(0, 200))) { this.array(word); return true; }
    return /[@+?!*]$/.test(word.text.slice(-1)) && Boolean(this.eat(/\([^()\n]*\)/y));
  }

  array(word) {
    const start = this.i;
    const items = [];
    this.i += 1;
    while (this.i < this.s.length) {
      this.eat(BLANK);
      const before = this.i;
      const c = this.s[before];
      if (c === ")") { this.i += 1; word.text += items.join(" "); return; }
      if (c === "\n") { this.newline(); continue; }
      if (c === "#") { this.comment(); continue; }
      const item = this.word();
      append(word.subs, item.subs);
      items.push(item.text);
      if (this.i === before) this.i += 1;
    }
    this.unclosed(start);
  }

  doubleQuote(word) {
    const start = this.i;
    this.i += 1;
    while (this.i < this.s.length) {
      const plain = this.eat(/[^"\\$`]+/y);
      if (plain) { word.text += plain[0]; continue; }
      const c = this.s[this.i];
      if (c === '"') { this.i += 1; return; }
      if (c === "$") { this.dollar(word, true); continue; }
      if (c === "`") { this.backtick(word); continue; }
      const next = this.s[this.i + 1] ?? "";
      if (next !== "\n") word.text += '"\\$`'.includes(next) ? next : `\\${next}`;
      this.i += 2;
    }
    this.unclosed(start);
  }

  backtick(word) {
    const start = this.i;
    this.i += 1;
    word.text += "$()";
    append(word.subs, this.substitution("`", start));
  }

  dollar(word, isInQuotes) {
    const start = this.i;
    const next = this.s[start + 1];
    if (next === "{") return this.brace(word, isInQuotes);
    if (next === "'" && !isInQuotes) return this.ansiQuote(word);
    if (next !== "(") { word.text += this.eat(VARIABLE)[0]; return undefined; }
    this.i = start + 1;
    if (this.s[start + 2] === "(" && this.arithmetic(word)) { word.text += "$(())"; return undefined; }
    this.i = start + 2;
    word.text += "$()";
    append(word.subs, this.substitution(")", start));
    return undefined;
  }

  /** Eat (( .. )). False = it was two nested subshells, caller must read it as code. */
  arithmetic(word) {
    const start = this.i;
    let depth = 0;
    let lastInner = -1;
    while (this.i < this.s.length && this.s[this.i] !== "\n") {
      const c = this.s[this.i];
      if (c === "$" && this.s[this.i + 1] === "(" && this.s[this.i + 2] !== "(") { this.dollar(word, true); continue; }
      this.i += 1;
      if (c === "(") depth += 1;
      if (c !== ")") continue;
      depth -= 1;
      if (depth === 1) lastInner = this.i;
      if (depth > 0) continue;
      if (lastInner === this.i - 1) return true;
      this.i = start;
      return false;
    }
    return true;
  }

  brace(word, isInQuotes) {
    const start = this.i;
    this.i += 2;
    if (this.depth >= MAX_DEPTH) { word.text += "${"; return; }
    this.depth += 1;
    const inner = newWord(start);
    let isClosed = false;
    while (this.i < this.s.length && !isClosed) {
      if (this.eat(/[^}\\'"$`]+/y)) continue;
      const c = this.s[this.i];
      if (c === "}") { this.i += 1; isClosed = true; }
      else if (c === "$") this.dollar(inner, isInQuotes);
      else if (c === "'" && isInQuotes) this.i += 1;
      else this.special(inner, c);
    }
    this.depth -= 1;
    if (!isClosed) this.unclosed(start);
    word.text += this.s.slice(start, this.i);
    append(word.subs, inner.subs);
  }

  ansiQuote(word) {
    const start = this.i;
    this.i += 2;
    while (this.i < this.s.length && this.s[this.i] !== "'") this.i += this.s[this.i] === "\\" ? 2 : 1;
    if (this.i >= this.s.length) this.unclosed(start);
    const { text, count } = decodeEscapes(this.s.slice(start + 2, this.i));
    this.i += 1;
    word.quoted = true;
    word.text += text;
    if (count >= 4) word.isEscaped = true;
  }
}

/** Read script. When a quote never close, start again on next line, so rest is not lost. */
export function parseScript(text, baseLine = 1) {
  const commands = [];
  const functions = new Set();
  const lostAt = [];
  const outer = [];
  let from = 0;
  for (let round = 0; round <= MAX_RESTARTS; round += 1) {
    const reader = new Reader(text, { from, baseLine });
    const main = reader.list(null);
    for (const name of reader.functions) functions.add(name);
    const { openAt } = reader;
    append(commands, reader.all.filter((command) => command.line <= reader.lineAt(openAt)));
    append(outer, main);
    if (openAt === Infinity) break;
    lostAt.push(reader.lineAt(openAt));
    const next = text.indexOf("\n", openAt);
    if (next === -1) break;
    from = next + 1;
  }
  return { commands: commands.sort((a, b) => a.line - b.line), functions, lostAt, outer };
}
