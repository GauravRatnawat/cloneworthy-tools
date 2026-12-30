// Turn result of check into page parts.
import { el, finding } from "../tools.mjs";
import { showLine } from "./hidden.mjs";
import { count, installScripts, linkedFolders, notThere, pageUrl, pickStack, rawUrl, treeFacts } from "./logic.mjs";

const MAX_OPEN = 8; // more findings than this go behind a fold

const day = (text) => new Date(text).toLocaleDateString("en", { day: "numeric", month: "long", year: "numeric" });
const number = (n) => Number(n).toLocaleString("en");
const link = (href, text) => el("a", { href, rel: "noopener noreferrer" }, text);

/** "3 years ago" next to a date, so nobody has to count. */
function ago(text) {
  const days = Math.floor((Date.now() - new Date(text)) / 86_400_000);
  if (days < 1) return "today";
  const [n, unit] = days < 60 ? [days, "day"] : days < 730 ? [Math.floor(days / 30.4), "month"] : [Math.floor(days / 365.25), "year"];
  return `${n} ${unit}${n === 1 ? "" : "s"} ago`;
}

/** Fill target and give back the heading that should get focus. */
export function showResults(target, result) {
  const top = verdict(result);
  const parts = result.empty ? [top, upkeep(result)] : [
    top,
    group(result, "install", "When you install or build it", "These run on your machine as part of the install command you type."),
    group(result, "open", "When you open the folder", "These belong to editors, coding agents, shells and git. Each one says if you get asked first."),
    hidden(result), scripts(result), upkeep(result), next(result),
  ];
  target.replaceChildren(...parts.filter(Boolean));
  return top.querySelector("h2");
}

function verdict({ repo, findings, empty, truncated, tree, files, left }) {
  const [stop, look] = [count(findings, "stop"), count(findings, "look")];
  const title = empty ? `${repo.full_name} is empty` : stop
    ? `${stop} ${stop === 1 ? "thing runs" : "things run"} in ${repo.full_name} with no question asked`
    : `Nothing found in ${repo.full_name} that runs with no question asked`;
  const more = look ? ` ${look} more ${look === 1 ? "needs" : "need"} a look: ${look === 1 ? "it runs" : "they run"} after you say yes, or a person should read ${look === 1 ? "it" : "them"}.` : "";
  const lead = empty ? "GitHub says this repo has no files yet, so there is nothing to run and nothing to check." : `${stop ? "Many healthy projects do this, so read the lines before you judge." : "We looked at the files listed below, not at the code itself."}${more}`;
  const notes = [];
  if (truncated) notes.push(`This repo is so big that GitHub sent only the first ${number(tree.length)} entries of its file list. Files after that were not checked. To be sure, clone it without installing and search there.`);
  if (left.length) notes.push(`${files.length + left.length} files matched. This page read the ${files.length} most telling ones, root folder first. The rest are listed here.`);
  for (const folder of linkedFolders(tree)) notes.push(`${showLine(folder)} is a link to another folder. This page did not follow it, so open it yourself.`);
  return el("section", {}, el("h2", { tabindex: "-1" }, title), el("p", { class: "lead" }, lead), ...notes.map((note) => el("p", { class: "error" }, note)), left.length ? unreadList(repo, left) : "");
}

function unreadList(repo, left) {
  const shown = left.slice(0, 200);
  const items = shown.map((file) => el("li", {}, link(pageUrl(repo.full_name, repo.default_branch, file.path), showLine(file.path))));
  if (left.length > shown.length) items.push(el("li", {}, `and ${left.length - shown.length} more`));
  return el("details", {}, el("summary", {}, `${left.length} files this page did not read`), el("ul", { class: "quote" }, ...items));
}

/** One finding as row, with lines as proof and links to file on GitHub. */
function row(repo, item) {
  const body = item.body.map((text) => el("p", {}, text));
  if (item.lines?.length) {
    const quote = item.lines.map(({ line, text }) => `${String(line).padStart(4)}  ${text}`).join("\n");
    body.push(el("div", { class: "quote", dir: "ltr" }, el("code", {}, quote)));
  }
  if (item.path) {
    const url = (path, line) => pageUrl(repo.full_name, repo.default_branch, path, line);
    const links = el("p", {}, link(url(item.path, item.lines?.[0]?.line), `Open ${showLine(item.path)}`));
    if (item.script) links.append(" and ", link(url(item.script), `the script it starts, ${showLine(item.script)}`));
    body.push(links);
  }
  return finding(item.level, item.title, ...body);
}

function rows(repo, items) {
  const all = items.map((item) => row(repo, item));
  const first = el("ul", { class: "finds" }, ...all.slice(0, MAX_OPEN));
  if (all.length <= MAX_OPEN) return [first];
  return [first, el("details", {}, el("summary", {}, `Show ${all.length - MAX_OPEN} more`), el("ul", { class: "finds" }, ...all.slice(MAX_OPEN)))];
}

function group({ repo, findings, left, truncated }, name, title, lead) {
  const items = findings.filter((item) => item.group === name);
  const missing = notThere(findings, left, name);
  if (missing.length) {
    items.push({ level: "fine", title: items.length ? "Nothing else found here" : "Nothing found here", body: [`${truncated ? "Not in the part of the file list we got" : "Checked and not found"}: ${missing.join(", ")}.`] });
  }
  return el("section", {}, el("h2", {}, title), el("p", { class: "lead" }, lead), ...rows(repo, items));
}

function hidden({ repo, findings, files }) {
  const items = findings.filter((item) => item.group === "hidden");
  const read = files.filter((file) => file.kind === "text" && !file.problem).map((file) => showLine(file.path));
  if (!items.length) {
    items.push(read.length
      ? { level: "fine", title: "No hidden characters found", body: [`Checked ${read.join(", ")}.`] }
      : { level: "info", title: "No such files here", body: ["This repo has no README, AGENTS.md, CLAUDE.md or other instruction file that we check."] });
  }
  return el("section", {}, el("h2", {}, "Text you cannot see"),
    el("p", { class: "lead" }, "Coding agents read the README and instruction files. Hidden characters there can tell an agent things that you do not see."), ...rows(repo, items));
}

function scripts({ repo, tree }) {
  const paths = installScripts(tree);
  if (!paths.length) return null;
  const items = paths.map((path) => {
    const raw = rawUrl(repo.full_name, repo.default_branch, path);
    return { level: "info", title: showLine(path), node: link(`../install-script/?url=${encodeURIComponent(raw)}`, "Read it line by line in the install script reader") };
  });
  return el("section", {}, el("h2", {}, "Install scripts in this repo"), el("p", { class: "lead" }, "These run only when you start them. Read them before you do."),
    el("ul", { class: "finds" }, ...items.map((item) => finding(item.level, item.title, el("p", {}, item.node)))));
}

function licenseText({ license }) {
  if (!license) return "None found by GitHub. Without one, the author has not said how you may use the code. Ask before you build on it.";
  if (license.spdx_id === "NOASSERTION") return "There is a license file, but GitHub does not recognise it. It may be custom or a mix, so read it yourself.";
  return license.name;
}

function releaseText(release) {
  if (release.none) return "None on GitHub. The project may publish somewhere else.";
  if (release.failed) return "Could not be loaded this time.";
  return `${showLine(release.tag_name)}, ${day(release.published_at)} (${ago(release.published_at)})`;
}

function upkeep({ repo, release, tree, empty, truncated }) {
  const facts = treeFacts(tree);
  const none = truncated ? "Not in the part of the file list we got" : "None found";
  const list = [
    ["License", licenseText(repo)],
    ["Created", `${day(repo.created_at)} (${ago(repo.created_at)})`],
    ["Last push", repo.pushed_at ? `${day(repo.pushed_at)} (${ago(repo.pushed_at)})` : "Never"],
    ["Archived", repo.archived ? "Yes. The owner made it read only, so expect no fixes." : "No"],
    ["Latest release", releaseText(release)],
    ["Stars", number(repo.stargazers_count)],
    ["Open issues", `${number(repo.open_issues_count)}, pull requests included`],
    ["Fork", repo.fork ? `Yes, of ${repo.parent?.full_name ?? "another repo"}. Check if the original fits you better.` : "No"],
  ];
  if (!empty) {
    list.push(["Lockfile", facts.locks.length ? `${facts.locks.join(", ")}. Installs can repeat the same versions.` : `${none}. Two installs can get different versions.`],
      ["Tests", facts.tests ? `${number(facts.tests)} files look like tests` : none],
      ["Automatic checks", facts.ci ? `${number(facts.ci)} CI ${facts.ci === 1 ? "file" : "files"}` : none]);
  }
  return el("section", {}, el("h2", {}, "Is somebody looking after it?"), el("dl", { class: "facts" }, ...list.flatMap(([name, text]) => [el("dt", {}, name), el("dd", {}, text)])));
}

function next({ repo, tree }) {
  const url = `../sandbox/?repo=${repo.full_name.split("/").map(encodeURIComponent).join("/")}&stack=${pickStack(tree, repo.language)}`;
  return el("section", {}, el("h2", {}, "Want to try it anyway?"),
    el("p", { class: "lead" }, "Run it in a container that cannot see your files or keys. ", link(url, `Build a sandbox for ${repo.full_name}`), "."));
}
