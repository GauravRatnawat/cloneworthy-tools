// Hidden text in files that people and AI agents read as instructions.
import { findHidden } from "./hidden.mjs";

const TITLES = {
  tag: (path) => `${path} has text you cannot see`,
  bidi: (path) => `${path} has characters that change reading order`,
  zero: (path) => `${path} has zero width characters`,
};

const WHY = {
  tag: "Unicode tag characters show nothing on screen, but an AI agent that reads the file can read them.",
  bidi: "These can make a line look different from what a computer reads. They are normal around Arabic or Hebrew text and odd elsewhere.",
  zero: "Most often these are leftovers from copy and paste. They can also split a word to hide it from search.",
};

const MAX_CODES = 6;
const MAX_LINES = 5;
const MAX_DECODED = 600;

export function hiddenRule(file) {
  const base = { group: "hidden", kind: file.kind, path: file.path };
  if (file.problem) return [{ ...base, level: "look", title: `${file.path} was not read`, body: [file.problem], lines: [] }];
  const hits = findHidden(file.text);
  return ["tag", "bidi", "zero"].flatMap((kind) => {
    const mine = hits.filter((hit) => hit.kind === kind);
    return mine.length ? [{ ...base, level: "look", title: TITLES[kind](file.path), body: bodyOf(kind, mine), lines: linesOf(mine) }] : [];
  });
}

function bodyOf(kind, hits) {
  const codes = [...new Set(hits.flatMap((hit) => hit.codes))];
  const rows = new Set(hits.map((hit) => hit.line)).size;
  const total = hits.reduce((sum, hit) => sum + hit.count, 0);
  const more = codes.length > MAX_CODES ? ` and ${codes.length - MAX_CODES} more` : "";
  const body = [`${total} hidden ${total === 1 ? "character" : "characters"} on ${rows} ${rows === 1 ? "line" : "lines"}: ${codes.slice(0, MAX_CODES).join(", ")}${more}. ${WHY[kind]}`];
  const decoded = hits.map((hit) => hit.decoded).filter(Boolean).join(" ");
  if (decoded) body.push(`Decoded, it says: ${decoded.length > MAX_DECODED ? `${decoded.slice(0, MAX_DECODED)} [cut]` : decoded}`);
  return body;
}

function linesOf(hits) {
  const seen = new Map(hits.map((hit) => [hit.line, hit.text]));
  return [...seen].slice(0, MAX_LINES).map(([line, text]) => ({ line, text }));
}
