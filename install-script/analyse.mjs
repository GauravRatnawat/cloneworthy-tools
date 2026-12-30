// Run parser and rules on one script. Pure, no DOM, safe on bad input.
import { writesOf } from "./places.mjs";
import { readCommands } from "./resolve.mjs";
import { RULES, prepare, matches } from "./rules.mjs";

const MAX_CHARS = 1_000_000; // page reject over this too. Cut here so run never blow up.
const LEVEL_ORDER = { stop: 0, look: 1, fine: 2, info: 3 };
const SOURCE_MAX = 1000; // one huge line must not blow the page

/** Read script text. Give findings, lines parser lost, and command count. Never throw. */
export function analyseScript(text) {
  const findings = [];
  const result = { findings, lostAt: [], commandCount: 0 };
  if (typeof text !== "string" || !text.trim()) return result;
  let lines = [];
  try {
    const cut = text.length > MAX_CHARS ? text.slice(0, MAX_CHARS) : text;
    lines = cut.split("\n");
    const script = prepare(readCommands(cut), writesOf);
    result.commandCount = script.commands.length;
    result.lostAt = [...new Set(script.lostAt ?? [])].sort((a, b) => a - b);
    if (cut.length < text.length) {
      const lastLine = lines.length;
      if (!result.lostAt.includes(lastLine)) result.lostAt.push(lastLine);
    }
    const seen = new Set();
    for (const command of script.commands) {
      for (const rule of RULES) {
        let hit = false;
        try {
          hit = matches(rule, command, script);
        } catch {
          hit = false; // one bad command must not lose the rest
        }
        if (!hit) continue;
        const line = command.line ?? 1;
        const key = `${rule.id}:${line}`;
        if (seen.has(key)) continue;
        seen.add(key);
        findings.push({
          level: rule.level,
          group: rule.group,
          ruleId: rule.id,
          title: rule.title,
          explain: rule.explain,
          line,
          source: (lines[line - 1] ?? "").replace(/\r$/, "").slice(0, SOURCE_MAX),
        });
      }
    }
  } catch {
    // Parser broke. Return what we have so far.
  }
  findings.sort((a, b) =>
    (LEVEL_ORDER[a.level] ?? 9) - (LEVEL_ORDER[b.level] ?? 9)
    || a.line - b.line
    || a.ruleId.localeCompare(b.ruleId));
  return result;
}
