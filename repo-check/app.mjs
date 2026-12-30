// Network and page of repo check. All text from GitHub go in as text, never as HTML.
import { mood } from "../tools.mjs";
import { MAX_BYTES, analyse, count, parseRepo, pickFiles, rawUrl, resolveLink } from "./logic.mjs";
import { showResults } from "./view.mjs";

const API = "https://api.github.com/repos";
const TIMEOUT = 45_000; // big file list is some MB, slow phone need time
const AT_ONCE = 6;

const $ = (id) => document.getElementById(id);
let running = null;

/** Error with text that visitor can act on. */
class CheckError extends Error {}

/** Fetch that say "offline" and "too slow" in plain words. */
async function load(url, signal) {
  try {
    return await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT)]), credentials: "omit" });
  } catch (error) {
    if (signal.aborted) throw error;
    if (error.name === "TimeoutError") throw new CheckError("GitHub took too long to answer. Try again in a minute.");
    throw new CheckError("Could not reach GitHub. Check your connection, and check that no blocker stops api.github.com. Then try again.");
  }
}

function limitError(response) {
  const reset = Number(response.headers.get("x-ratelimit-reset"));
  const spent = response.headers.get("x-ratelimit-remaining") === "0";
  if (spent && reset) {
    const at = new Date(reset * 1000);
    const minutes = Math.max(1, Math.ceil((at - Date.now()) / 60_000));
    return new CheckError(`GitHub allows 60 anonymous requests per hour from one address, and yours are used up. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}, at ${at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`);
  }
  return new CheckError("GitHub refused this request for now. Wait a few minutes, then try again.");
}

async function api(path, signal) {
  const response = await load(`${API}/${path}`, signal);
  if (response.status === 403 || response.status === 429) throw limitError(response);
  return response;
}

const seen = (response) => new CheckError(`GitHub answered with error ${response.status}. Try again in a few minutes.`);

async function loadRepo({ owner, repo }, signal) {
  const response = await api(`${owner}/${repo}`, signal);
  if (response.status === 404) throw new CheckError(`GitHub shows no public repo named ${owner}/${repo}. Check the spelling. If it is private, this page cannot see it.`);
  if (response.status === 451) throw new CheckError(`GitHub blocks ${owner}/${repo} for legal reasons, so there is nothing to check.`);
  if (!response.ok) throw seen(response);
  return response.json();
}

async function loadTree(repo, signal) {
  const response = await api(`${repo.full_name}/git/trees/${encodeURIComponent(repo.default_branch)}?recursive=1`, signal);
  if (response.status === 409) return { tree: [], truncated: false, empty: true };
  if (!response.ok) throw seen(response);
  return response.json();
}

/** Release is extra. When it fail, page say so and rest still work. */
async function loadRelease(repo, signal) {
  try {
    const response = await api(`${repo.full_name}/releases/latest`, signal);
    if (response.status === 404) return { none: true };
    return response.ok ? await response.json() : { failed: true };
  } catch (error) {
    if (signal.aborted) throw error;
    return { failed: true };
  }
}

async function loadText(repo, path, signal) {
  const response = await load(rawUrl(repo.full_name, repo.default_branch, path), signal);
  if (!response.ok) throw new CheckError(`GitHub answered with error ${response.status} for this file.`);
  return response.text();
}

/** Give file plus text, or plus problem. One bad file never stop the check. */
async function readFile(repo, file, paths, signal) {
  if (file.size > MAX_BYTES) return { ...file, problem: "The file is larger than 1 MB, so this page did not read it." };
  try {
    const text = await loadText(repo, file.path, signal);
    if (!file.isLink) return { ...file, text };
    // Git keep a link as small file with target path in it.
    const target = resolveLink(file.path, text);
    if (!target || !paths.has(target)) return { ...file, problem: `The file is a link to ${text.trim().slice(0, 200)}, and this page cannot follow it.` };
    return { ...file, text: await loadText(repo, target, signal) };
  } catch (error) {
    if (signal.aborted) throw error;
    return { ...file, problem: error instanceof CheckError ? error.message : "The file could not be read." };
  }
}

async function readAll(repo, files, tree, signal) {
  const paths = new Set(tree.map((entry) => entry.path));
  const done = [];
  for (let at = 0; at < files.length; at += AT_ONCE) {
    say(`Reading files, ${at} of ${files.length} done.`);
    done.push(...await Promise.all(files.slice(at, at + AT_ONCE).map((file) => readFile(repo, file, paths, signal))));
  }
  return done;
}

const say = (text) => { $("status").textContent = text; };

function showError(text) {
  const box = $("error");
  box.textContent = text;
  box.hidden = !text;
  $("repo").toggleAttribute("aria-invalid", Boolean(text));
}

async function gather(wanted, signal) {
  const repo = await loadRepo(wanted, signal);
  say("Found it. Reading the list of files.");
  const [list, release] = await Promise.all([loadTree(repo, signal), loadRelease(repo, signal)]);
  const { picked, left } = pickFiles(list.tree);
  const files = await readAll(repo, picked, list.tree, signal);
  return { repo, release, tree: list.tree, truncated: list.truncated, empty: Boolean(list.empty), files, left, findings: analyse(files, list.tree) };
}

function summary({ repo, findings, empty }) {
  if (empty) return `${repo.full_name} is empty.`;
  const [stop, look] = [count(findings, "stop"), count(findings, "look")];
  return `Checked ${repo.full_name}. ${stop || "Nothing"} found that ${stop > 1 ? "run" : "runs"} with no question, ${look} more to look at.`;
}

async function check(input, fromVisitor) {
  running?.abort(); // new check win, old one must never write to page
  running = null;
  const wanted = parseRepo(input);
  if (!wanted) {
    say("");
    showError("That does not look like a GitHub repo. Type it as owner/repo, or paste a link that starts with https://github.com/.");
    $("repo").focus();
    return;
  }
  const mine = new AbortController();
  running = mine;
  showError("");
  mood("wait");
  $("results").replaceChildren();
  $("repo").value = `${wanted.owner}/${wanted.repo}`;
  history.replaceState(null, "", `?repo=${wanted.owner}/${wanted.repo}`);
  say(`Asking GitHub about ${wanted.owner}/${wanted.repo}.`);
  try {
    const result = await gather(wanted, mine.signal);
    if (running !== mine) return;
    const heading = showResults($("results"), result);
    mood(count(result.findings, "stop") ? "warn" : "good");
    say(summary(result));
    if (fromVisitor) heading.focus();
  } catch (error) {
    if (running !== mine) return;
    if (!(error instanceof CheckError)) console.error(error);
    say("");
    showError(error instanceof CheckError ? error.message : "Something in this page broke while it read the repo. Try again, or try another repo.");
    if (fromVisitor) $("repo").focus();
  }
}

$("ask").addEventListener("submit", (event) => {
  event.preventDefault();
  check($("repo").value, true);
});
for (const button of document.querySelectorAll("[data-repo]")) {
  button.addEventListener("click", () => check(button.dataset.repo, true));
}
const shared = new URLSearchParams(location.search).get("repo");
if (shared) {
  $("repo").value = shared;
  check(shared, false);
}
