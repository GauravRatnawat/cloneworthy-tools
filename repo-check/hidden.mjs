// Find characters that reader cannot see but computer and AI agent can.

const HIDDEN = /[\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]/u;
const HIDDEN_RUN = new RegExp(`${HIDDEN.source}+`, "gu");

// Flag of England, Scotland and so on: black flag, short region code in tag characters, end tag.
// Only short codes pass, else long hidden text could ride behind a flag.
// https://www.unicode.org/reports/tr51/#def_emoji_tag_sequence
const FLAG = /\u{1F3F4}[\u{E0030}-\u{E0039}\u{E0061}-\u{E007A}]{3,7}\u{E007F}/gu;

// Joiner between two emoji make one emoji, like family or rainbow flag.
// https://www.unicode.org/reports/tr51/#Emoji_ZWJ_Sequences
const EMOJI_JOIN = /(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u20E3])\u200D(?=\p{Extended_Pictographic})/gu;

// These scripts need joiners to spell words right. https://www.unicode.org/reports/tr31/#Layout_and_Format_Control_Characters
const JOINED = ["Arabic", "Syriac", "Mongolian", "Nko", "Devanagari", "Bengali", "Gurmukhi", "Gujarati", "Oriya", "Tamil",
  "Telugu", "Kannada", "Malayalam", "Sinhala", "Khmer", "Myanmar", "Tibetan"].map((s) => `\\p{scx=${s}}`).join("");
const SCRIPT_JOIN = new RegExp(`(?<=[${JOINED}])[\\u200C\\u200D]`, "gu");

// These scripts write no space between words, so zero width space mark where line may break.
const NO_SPACE = ["Thai", "Lao", "Khmer", "Myanmar", "Tibetan"].map((s) => `\\p{scx=${s}}`).join("");
const WORD_BREAK = new RegExp(`(?<=[${NO_SPACE}])\\u200B|\\u200B(?=[${NO_SPACE}])`, "gu");

const RIGHT_TO_LEFT = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;
const MARKS = /[\u061C\u200E\u200F]/gu;

const codeOf = (char) => `U+${char.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}`;
const isTag = (code) => code >= 0xe0000 && code <= 0xe007f;
const isBidi = (code) => code === 0x61c || code === 0x200e || code === 0x200f || (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069);

/** Tag characters are ASCII moved up by 0xE0000. Move back and text is readable. */
export function decodeTags(text) {
  return [...text].map((c) => c.codePointAt(0)).filter((n) => n >= 0xe0020 && n <= 0xe007e).map((n) => String.fromCodePoint(n - 0xe0000)).join("");
}

/** Put a normal use to rest: swap for same number of plain dots, so positions stay right. */
const blank = (match) => ".".repeat(match.length);

function maskNormal(line) {
  const masked = line.replace(FLAG, blank).replace(EMOJI_JOIN, blank).replace(SCRIPT_JOIN, blank).replace(WORD_BREAK, blank);
  return RIGHT_TO_LEFT.test(line) ? masked.replace(MARKS, blank) : masked;
}

/** Hits: {kind: "tag" | "bidi" | "zero", line, codes, decoded, text} */
export function findHidden(text) {
  const body = text.startsWith("\uFEFF") ? text.slice(1) : text;
  return body.split(/\r\n|\n|\r/).flatMap((line, index) => {
    if (!HIDDEN.test(line)) return [];
    return [...maskNormal(line).matchAll(HIDDEN_RUN)].flatMap((match) => hitsInRun(match[0], line, index + 1, match.index));
  });
}

function hitsInRun(run, line, number, at) {
  const chars = [...run];
  const start = Math.max(0, at - 60);
  const text = showLine(line.slice(start, at + run.length + 60).replace(/^[\uDC00-\uDFFF]/, ""));
  const groups = { tag: [], bidi: [], zero: [] };
  for (const char of chars) {
    const code = char.codePointAt(0);
    groups[isTag(code) ? "tag" : isBidi(code) ? "bidi" : "zero"].push(char);
  }
  return Object.entries(groups).filter(([, found]) => found.length).map(([kind, found]) => ({
    kind, line: number, count: found.length, text,
    codes: [...new Set(found.map(codeOf))],
    decoded: kind === "tag" ? decodeTags(found.join("")) : "",
  }));
}

const MAX_SHOWN = 400;

/** Make repo text honest to look at: hidden characters get a name, long gaps and long lines get cut. */
export function showLine(line) {
  let from = 0;
  let named = "";
  for (const { 0: run, index } of maskNormal(line).matchAll(HIDDEN_RUN)) {
    const chars = [...run];
    named += line.slice(from, index) + (chars.length > 3 ? `[${chars.length} hidden characters]` : chars.map((c) => `[${codeOf(c)}]`).join(""));
    from = index + run.length;
  }
  named = (named + line.slice(from))
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, (c) => `[${codeOf(c)}]`)
    // Old trick: push command far right with spaces so nobody see it.
    .replace(/(?<=\S)[ \t\u00A0]{20,}(?=\S)/g, (gap) => ` [${gap.length} spaces] `)
    .trim();
  return named.length > MAX_SHOWN ? `${named.slice(0, MAX_SHOWN)} [cut, line has ${named.length} characters]` : named;
}
