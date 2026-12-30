// Small JSON reader that allow comments and trailing commas, and remember line of every value.
// Why own reader: JSON.parse give no line numbers, and page must show exact line as proof.

const MAX_DEPTH = 100; // hostile file with deep nesting must not blow stack

/** Error say what is wrong and on which line. */
export class JsoncError extends Error {}

/** Node: {line, value} for plain value, {line, items} for list, {line, entries: Map} for object. */
export function parseJsonc(text) {
  const state = { text, at: text.startsWith("\uFEFF") ? 1 : 0, line: 1 };
  skip(state);
  const node = readValue(state, 0);
  skip(state);
  if (state.at < text.length) fail(state, "extra text after the end");
  return node;
}

/** get(node, "a", "b") walk down objects. Give undefined when path is not there. */
export function get(node, ...keys) {
  return keys.reduce((now, key) => now?.entries?.get(key), node);
}

/** Text value or undefined, so caller need no type check. */
export const str = (node) => (typeof node?.value === "string" ? node.value : undefined);

/** Every text value below node, with line. Command can be text, list or object of both. */
export function strings(node) {
  if (!node) return [];
  if (node.items) return node.items.flatMap(strings);
  if (node.entries) return [...node.entries.values()].flatMap(strings);
  return typeof node.value === "string" ? [{ line: node.line, value: node.value }] : [];
}

function fail(state, what) {
  throw new JsoncError(`${what} on line ${state.line}`);
}

function move(state, to) {
  for (; state.at < to; state.at += 1) if (state.text[state.at] === "\n") state.line += 1;
}

/** Jump over space and comments. String never come here, so // in URL is no problem. */
function skip(state) {
  const { text } = state;
  for (;;) {
    let end = state.at;
    while (end < text.length && /\s/.test(text[end])) end += 1;
    move(state, end);
    if (text.startsWith("//", end)) {
      const stop = text.indexOf("\n", end);
      move(state, stop < 0 ? text.length : stop);
    } else if (text.startsWith("/*", end)) {
      const stop = text.indexOf("*/", end + 2);
      if (stop < 0) fail(state, "comment is never closed");
      move(state, stop + 2);
    } else return;
  }
}

function readValue(state, depth) {
  if (depth > MAX_DEPTH) fail(state, "nested too deep");
  const { line } = state;
  const char = state.text[state.at];
  if (char === "{") return { line, entries: readObject(state, depth) };
  if (char === "[") return { line, items: readList(state, depth) };
  if (char === '"') return { line, value: readString(state) };
  return { line, value: readWord(state) };
}

function readObject(state, depth) {
  const entries = new Map();
  state.at += 1;
  for (;;) {
    skip(state);
    if (state.text[state.at] === "}") break;
    if (state.text[state.at] !== '"') fail(state, "expected a quoted name");
    const { line } = state;
    const key = readString(state);
    skip(state);
    if (state.text[state.at] !== ":") fail(state, "expected a colon");
    state.at += 1;
    skip(state);
    entries.set(key, { ...readValue(state, depth + 1), keyLine: line });
    if (!comma(state, "}")) break;
  }
  state.at += 1;
  return entries;
}

function readList(state, depth) {
  const items = [];
  state.at += 1;
  for (;;) {
    skip(state);
    if (state.text[state.at] === "]") break;
    items.push(readValue(state, depth + 1));
    if (!comma(state, "]")) break;
  }
  state.at += 1;
  return items;
}

/** True when more can come, false when closing sign is next. */
function comma(state, close) {
  skip(state);
  const char = state.text[state.at];
  if (char === close) return false;
  if (char !== ",") fail(state, `expected a comma or ${close}`);
  state.at += 1;
  return true;
}

function readString(state) {
  const { text } = state;
  let end = state.at + 1;
  while (end < text.length && text[end] !== '"' && text[end] !== "\n") end += text[end] === "\\" ? 2 : 1;
  if (text[end] !== '"') fail(state, "text is never closed");
  // Raw tab in text is wrong JSON, but editors read it, so we read it too.
  const raw = text.slice(state.at, end + 1).replace(/[\u0000-\u001f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    fail(state, "text has a wrong escape");
  }
  state.at = end + 1;
  return value;
}

function readWord(state) {
  const word = /^[-+.\w]*/.exec(state.text.slice(state.at, state.at + 64))[0];
  let value;
  try {
    value = JSON.parse(word);
  } catch {
    fail(state, "unexpected text");
  }
  state.at += word.length;
  return value;
}
