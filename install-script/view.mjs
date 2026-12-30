// Turn analyse result into page parts. Script text go in as text only.
import { el, finding } from "../tools.mjs";
import { GROUPS } from "./rules.mjs";

const MAX_OPEN = 8; // more findings than this go behind a fold

const GROUP_TITLES = {
  network: ["Downloads and runs more code", "Code that comes from somewhere else, then runs here."],
  hidden: ["Hidden or encoded code", "Text you cannot read as plain commands."],
  remove: ["Deleting and overwriting", "Lines that remove files or put new ones in shared places."],
  private: ["Keys, passwords and sending data out", "Places where secrets live, and lines that send data away."],
  weaken: ["Protections switched off", "Checks that normally guard downloads and the system."],
  admin: ["Admin rights", "Lines that run with full rights over this computer."],
  stay: ["Changes that stay in place", "Things that still run or still accept logins after the install."],
  packages: ["Package managers", "Software sources and packages added while this runs."],
};

const link = (href, text) => el("a", { href, rel: "noopener noreferrer" }, text);
const count = (findings, level) => findings.filter((item) => item.level === level).length;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Fill target and give back the heading that should get focus. */
export function showResults(target, scriptText, result) {
  const lines = String(scriptText ?? "").split("\n");
  const parts = [
    verdict(result),
    ...Object.keys(GROUPS).map((group) => groupSection(group, result, lines)),
    limits(result),
    next(),
  ];
  target.replaceChildren(...parts.filter(Boolean));
  return target.querySelector("h2");
}

function verdict(result) {
  const { findings, lostAt, commandCount } = result;
  const stop = count(findings, "stop");
  const look = count(findings, "look");
  const title = stop
    ? `${plural(stop, "line")} ${stop === 1 ? "needs" : "need"} a stop before you run this`
    : look
      ? `Nothing needs a stop, but ${plural(look, "line")} ${look === 1 ? "needs" : "need"} a look`
      : "Nothing found that needs a stop or a look";
  const lead = stop || look
    ? `We read ${plural(commandCount, "command")} in this script. Many installers use admin rights and downloads, so read the flagged lines before you judge.`
    : `We read ${plural(commandCount, "command")} in this script and found no stop or look lines in ${commandCount === 1 ? "it" : "them"}. That still does not prove the script is safe.`;
  const notes = [];
  if (lostAt?.length) {
    notes.push(el("p", { class: "error" }, `${plural(lostAt.length, "line")} ${lostAt.length === 1 ? "was" : "were"} not read: ${lostAt.join(", ")}. Read those lines yourself.`));
  }
  return el("section", {}, el("h2", { tabindex: "-1" }, title), el("p", { class: "lead" }, lead), ...notes);
}

/** One finding as row, with its own line as proof. */
function row(item, lines) {
  const body = [el("p", {}, item.explain)];
  const source = item.source || (lines[item.line - 1] ?? "").replace(/\r$/, "");
  if (source) {
    const quote = `${String(item.line).padStart(4)}  ${source}`;
    body.push(el("div", { class: "quote", dir: "ltr" }, el("code", {}, quote)));
  }
  return finding(item.level, item.title, ...body);
}

function rows(items, lines) {
  const all = items.map((item) => row(item, lines));
  const first = el("ul", { class: "finds" }, ...all.slice(0, MAX_OPEN));
  if (all.length <= MAX_OPEN) return [first];
  return [first, el("details", {}, el("summary", {}, `Show ${all.length - MAX_OPEN} more`), el("ul", { class: "finds" }, ...all.slice(MAX_OPEN)))];
}

function groupSection(group, result, lines) {
  const [title, lead] = GROUP_TITLES[group] ?? [group, ""];
  const items = result.findings.filter((item) => item.group === group);
  const body = items.length
    ? rows(items, lines)
    : [el("ul", { class: "finds" }, finding("fine", GROUPS[group].none))];
  return el("section", {}, el("h2", {}, title), lead ? el("p", { class: "lead" }, lead) : "", ...body);
}

function limits(result) {
  const items = [
    "This reader knows common sh, bash and zsh, not all of it. Odd lines can be misread, so a quiet result is not a clean bill.",
  ];
  if (result.lostAt?.length) {
    items.push(`Lines ${result.lostAt.join(", ")} were not read, because a quote or bracket never closed there. Read those lines yourself.`);
  }
  items.push(
    "A second script that this one downloads is not fetched or read here. Open that link and read that file too.",
    "This reader cannot prove a script is safe. It only flags lines that match the checks above.",
  );
  return el("section", {},
    el("div", { class: "limits" },
      el("h2", {}, "What this reader cannot see"),
      el("ul", {}, ...items.map((text) => el("li", {}, text)))));
}

function next() {
  return el("section", {}, el("h2", {}, "Want to try it anyway?"),
    el("p", { class: "lead" }, "Run it in a container that cannot see your files or keys. ", link("../sandbox/", "Build a sandbox before you run it"), "."),
    el("p", {}, "Not sure about the repo behind it? ", link("../repo-check/", "Check the repo first"), "."));
}
