// Pure part of repo check: read input, pick files, turn file text into findings. No network, no page.
import { installRules, npmMembers, cargoMembers } from "./rules-install.mjs";
import { openRules } from "./rules-open.mjs";
import { hiddenRule } from "./rules-hidden.mjs";

export const MAX_FILES = 25;
export const MAX_BYTES = 1_000_000;

const OWNER = /^[A-Za-z\d](?:[A-Za-z\d-]{0,38})$/;
const NAME = /^[\w.-]{1,100}$/;

/** "owner/repo" or any github.com link to {owner, repo}. Give null when it is neither. */
export function parseRepo(input) {
  let text = input.trim().replace(/^git@github\.com:/i, "").replace(/^(?:git\+)?(?:https?|ssh|git):\/\/(?:[^/@]*@)?/i, "https://");
  const isLink = /^(?:https:\/\/)?(?:www\.)?github\.com(?::\d+)?\//i.test(text);
  if (!isLink && text.startsWith("https://")) return null;
  text = text.replace(/^(?:https:\/\/)?(?:www\.)?github\.com(?::\d+)?\//i, "").split(/[?#]/)[0];
  const parts = text.split("/").filter(Boolean);
  if (parts.length < 2 || (!isLink && parts.length > 2)) return null;
  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, "");
  if (!OWNER.test(owner) || !NAME.test(repo) || repo === "." || repo === "..") return null;
  return { owner, repo };
}

/** Encode every part of path, keep the slashes. */
export const encodePath = (path) => path.split("/").map(encodeURIComponent).join("/");
export const rawUrl = (full, branch, path) => `https://raw.githubusercontent.com/${encodePath(full)}/${encodePath(branch)}/${encodePath(path)}`;
export const pageUrl = (full, branch, path, line) =>
  `https://github.com/${encodePath(full)}/blob/${encodePath(branch)}/${encodePath(path)}${line ? `?plain=1#L${line}` : ""}`;

// Order is also order of importance when there are more files than we may read.
// Match ignore case, because Mac and Windows open .VSCode same as .vscode.
const KINDS = [
  ["package", /^(.*\/)?package\.json$/i],
  ["pnpmspace", /^()pnpm-workspace\.yaml$/i],
  ["npmcode", /^()\.(?:npm-extension\.[mc]js|pnpmfile\.[mc]js)$/i],
  ["gyp", /^(.*\/)?binding\.gyp$/i],
  ["pyproject", /^(.*\/)?pyproject\.toml$/i],
  ["setup", /^(.*\/)?setup\.py$/i],
  ["cargo", /^()Cargo\.toml$/i],
  ["buildrs", /^(.*\/)?build\.rs$/i],
  ["cursorhooks", /^(.*\/)?\.cursor\/hooks\.json$/i],
  ["claude", /^(.*\/)?\.claude\/settings(?:\.local)?\.json$/i],
  ["mcp", /^(.*\/)?\.mcp\.json$/i],
  ["cursormcp", /^(.*\/)?\.cursor\/mcp\.json$/i],
  ["tasks", /^(.*\/)?\.vscode\/tasks\.json$/i],
  ["vscode", /^(.*\/)?\.vscode\/settings\.json$/i],
  ["devcontainer", /^(.*\/)?(?:\.devcontainer\/(?:[^/]+\/)?devcontainer|\.devcontainer)\.json$/i],
  ["envrc", /^(.*\/)?\.envrc$/i],
  ["text", /^(?:README(?:\.\w+)?|\.github\/copilot-instructions\.md|(.*\/)?(?:AGENTS\.md|CLAUDE\.md|SKILL\.md|\.cursorrules))$/i],
  ["gitmodules", /^()\.gitmodules$/i],
  ["husky", /^()\.husky\/(?:pre|post|commit|prepare|applypatch)[\w-]*$/i],
  ["lefthook", /^()\.?lefthook\.ya?ml$/i],
  ["precommit", /^()\.pre-commit-config\.ya?ml$/i],
];
const SKIP = /(^|\/)(?:node_modules|bower_components|fixtures?|__fixtures__|testdata)\//i;
const TESTISH = /(^|\/)(?:tests?|__tests__|spec|e2e|examples?|templates?|third_party|vendor)\//i;
const LINK_MODE = "120000";

const depthOf = (path) => path.split("/").length - 1;

function classify(entry) {
  if (entry.type !== "blob" || SKIP.test(entry.path)) return [];
  const rank = KINDS.findIndex(([, test]) => test.test(entry.path));
  if (rank < 0) return [];
  const [kind, test] = KINDS[rank];
  const base = (test.exec(entry.path)[1] ?? "").replace(/\/$/, "");
  return [{ path: entry.path, kind, base, rank, size: entry.size ?? 0, isLink: entry.mode === LINK_MODE }];
}

/** Files worth reading, most telling first: {picked, left}. Root before folders, tests last. */
export function pickFiles(tree, max = MAX_FILES) {
  const has = new Set(tree.map((entry) => entry.path));
  const beside = (file, name) => has.has(file.base ? `${file.base}/${name}` : name);
  const files = tree.flatMap(classify)
    // build.rs mean something only beside Cargo.toml.
    .filter((file) => file.kind !== "buildrs" || beside(file, "Cargo.toml"))
    .filter((file) => file.kind !== "gyp" || beside(file, "package.json"));
  const order = (file) => [TESTISH.test(file.path) ? 1 : 0, file.base ? 1 : 0, file.base && file.kind === "text" ? 1 : 0, file.base ? depthOf(file.base) : 0, file.rank];
  files.sort((a, b) => {
    const [x, y] = [order(a), order(b)];
    const at = x.findIndex((value, i) => value !== y[i]);
    return at < 0 ? (a.path < b.path ? -1 : 1) : x[at] - y[at];
  });
  return { picked: files.slice(0, max), left: files.slice(max) };
}

/** Where a link in the repo point to. Give null when it leave the repo. */
export function resolveLink(path, target) {
  if (target.startsWith("/")) return null;
  const parts = path.split("/").slice(0, -1);
  for (const part of target.trim().split("/")) {
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

/** Folders that are links hide their files from the file list, so we must say it. */
export function linkedFolders(tree) {
  return tree.filter((e) => e.mode === LINK_MODE && /^\.(?:claude|cursor|vscode|devcontainer|husky)$/i.test(e.path)).map((e) => e.path);
}

/**
 * files: [{path, kind, base, text}] or {…, problem: "why text is missing"}.
 * Give findings: {group, level, title, body: [text], path, lines: [{line, text}], script}.
 */
export function analyse(files, tree) {
  const paths = new Set(tree.map((entry) => entry.path));
  const root = (kind) => files.find((file) => file.kind === kind && !file.base);
  const ctx = { files, paths, npm: npmMembers(root("package"), root("pnpmspace")), cargo: cargoMembers(root("cargo")) };
  const rules = { ...installRules, ...openRules, text: hiddenRule };
  const found = files.flatMap((file) => rules[file.kind](file, ctx));
  const order = { stop: 0, look: 1, info: 2, fine: 3 };
  return found.map((finding, i) => ({ ...finding, i })).sort((a, b) => order[a.level] - order[b.level] || a.i - b.i);
}

export const count = (findings, level) => findings.filter((finding) => finding.level === level).length;

const NAMES = {
  install: [["package", "npm install scripts"], ["gyp", "binding.gyp"], ["npmcode", "npm or pnpm install code"], ["setup", "setup.py"], ["pyproject", "custom Python build code"], ["buildrs", "Cargo build.rs"]],
  open: [["claude", "Claude Code hooks"], ["mcp", ".mcp.json"], ["cursorhooks", "Cursor hooks"], ["cursormcp", "Cursor MCP servers"], ["tasks", "VS Code tasks that start on folder open"], ["devcontainer", "dev container commands"], ["envrc", ".envrc"], ["gitmodules", "submodules"], ["husky", "Husky hooks"], ["lefthook", "Lefthook"], ["precommit", "pre-commit"]],
};

/** What we looked for and did not find, as one list per group. */
export function notThere(findings, left, group) {
  const seen = new Set([...findings, ...left].map((item) => item.kind));
  return NAMES[group].filter(([kind]) => !seen.has(kind)).map(([, name]) => name);
}

const INSTALL_SCRIPT = /^(?:(?:scripts?|bin)\/)?(?:install|setup|bootstrap|uninstall|get)(?:[-_.][\w.-]*)?\.(?:sh|bash)$/i;

export function installScripts(tree) {
  return tree.filter((e) => e.type === "blob" && e.mode !== LINK_MODE && INSTALL_SCRIPT.test(e.path)).map((e) => e.path).slice(0, 10);
}

/** Which box the sandbox builder should start with. */
export function pickStack(tree, language) {
  const root = new Set(tree.map((entry) => entry.path));
  const stacks = [
    ["node", ["package.json"], ["JavaScript", "TypeScript"]],
    ["python", ["pyproject.toml", "setup.py", "requirements.txt"], ["Python"]],
    ["rust", ["Cargo.toml"], ["Rust"]],
    ["go", ["go.mod"], ["Go"]],
  ].filter(([, names]) => names.some((name) => root.has(name)));
  // Rust tool with a small package.json for docs is still Rust, so main language decide first.
  return (stacks.find(([, , languages]) => languages.includes(language)) ?? stacks[0] ?? ["other"])[0];
}

const LOCKS = /^(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|deno\.lock|poetry\.lock|uv\.lock|pdm\.lock|Pipfile\.lock|Cargo\.lock|go\.sum|Gemfile\.lock|composer\.lock|flake\.lock)$/;
const CI = /^(?:\.github\/workflows\/[^/]+\.ya?ml|\.gitlab-ci\.yml|\.circleci\/config\.yml|\.travis\.yml|azure-pipelines\.yml|Jenkinsfile|\.buildkite\/.+)$/;
const TESTS = /(?:^|\/)(?:tests?|__tests__|spec)\/|(?:\.|_)(?:test|spec)\.\w+$|(?:^|\/)test_[^/]+\.py$/i;

export function treeFacts(tree) {
  const paths = tree.filter((e) => e.type === "blob" && !/(^|\/)node_modules\//.test(e.path)).map((e) => e.path);
  return { locks: paths.filter((p) => LOCKS.test(p)), ci: paths.filter((p) => CI.test(p)).length, tests: paths.filter((p) => TESTS.test(p)).length };
}
