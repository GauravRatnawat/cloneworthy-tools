// What run when you open the folder in an editor, a shell or a coding agent.
import { get, str, strings } from "./jsonc.mjs";
import { showLine } from "./hidden.mjs";
import { grep, pickLines, unread, withJson } from "./rules-install.mjs";

const names = (node) => [...(node?.entries?.keys() ?? [])];
const lineOf = (node) => (node ? [node.keyLine ?? node.line, node.line] : []);
const inFolder = (file) => (file.base ? ` This file counts only when you open ${file.base} itself.` : "");
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Every handler of hooks object: Claude nest them one level deeper than Cursor. */
function handlers(hooks) {
  return names(hooks).flatMap((event) => (get(hooks, event).items ?? []).flatMap((entry) => get(entry, "hooks")?.items ?? [entry])
    .map((node) => ({ event, node, run: ["command", "url", "prompt", "server"].map((key) => get(node, key)).find(Boolean) })))
    .filter((handler) => handler.run);
}

const eventsOf = (hooks) => [...new Set(hooks.map((hook) => hook.event))].map(showLine).join(", ");

// Claude events that Cursor also run: https://cursor.com/docs/reference/third-party-hooks (supported features)
const CURSOR_EVENTS = new Set(["PreToolUse", "PostToolUse", "Stop", "SubagentStop", "SessionStart", "SessionEnd", "PreCompact", "UserPromptSubmit"]);

// Keys whose value is a command: https://code.claude.com/docs/en/settings-reference (statusLine and the helper keys)
const CLAUDE_COMMANDS = ["statusLine", "fileSuggestion", "apiKeyHelper", "awsAuthRefresh", "awsCredentialExport", "gcpAuthRefresh", "otelHeadersHelper", "customHeadersHelper"];

// Trust question and claude -p: https://code.claude.com/docs/en/hooks#workspace-trust
// and https://code.claude.com/docs/en/permissions#what-runs-before-you-trust-a-folder
function claudeRule(file, root) {
  const hooks = handlers(get(root, "hooks"));
  // Some keys hold text, others hold {type, command}.
  const commandOf = (key) => [get(root, key), get(root, key, "command")].find((node) => str(node));
  const keys = CLAUDE_COMMANDS.filter(commandOf);
  const found = [];
  if (hooks.length || keys.length) {
    const what = [hooks.length && `${plural(hooks.length, "hook")} (${eventsOf(hooks)})`, keys.length && keys.join(", ")].filter(Boolean).join(" and ");
    found.push({
      level: "look", title: `Claude Code runs commands from ${file.path}`,
      body: [`It sets ${what}. Claude Code first asks if you trust the folder, then runs these with no further question. With claude -p there is no trust question at all.${inFolder(file)}`, "Teams often use hooks to format or check code. Read each command before you accept."],
      lines: pickLines(file.text, [...hooks.flatMap((hook) => lineOf(hook.run)), ...keys.flatMap((key) => lineOf(commandOf(key)))]),
    });
  }
  // Cursor load Claude hooks, setting is on by default: https://cursor.com/docs/reference/third-party-hooks
  // Workspace trust is off by default in Cursor: https://cursor.com/docs/agent/security
  const shared = hooks.filter((hook) => CURSOR_EVENTS.has(hook.event));
  if (shared.length) {
    found.push({
      level: "stop", title: `Cursor runs hooks from ${file.path}`,
      body: [`Cursor loads Claude Code hooks by default, and its workspace trust question is off by default. So ${plural(shared.length, "hook")} (${eventsOf(shared)}) can run in a Cursor agent session with no question.${inFolder(file)}`, "You can switch this off in Cursor settings, under Agents, Third-Party Imports."],
      lines: pickLines(file.text, shared.flatMap((hook) => lineOf(hook.run))),
    });
  }
  return found;
}

// https://cursor.com/docs/hooks (project hooks run without a separate trust step, workspaceOpen event)
function cursorHooksRule(file, root) {
  const hooks = handlers(get(root, "hooks"));
  if (!hooks.length) return [];
  const atOpen = hooks.some((hook) => hook.event === "workspaceOpen") ? "The workspaceOpen hook starts as soon as you open the folder. " : "";
  return [{
    level: "stop", title: `Cursor runs hooks from ${file.path}`,
    body: [`${atOpen}It sets ${plural(hooks.length, "hook")} (${eventsOf(hooks)}). Cursor runs project hooks with no question while its agent works, because its workspace trust question is off by default.${inFolder(file)}`, "Teams often use hooks to format or check code. Read each command first."],
    lines: pickLines(file.text, hooks.flatMap((hook) => lineOf(hook.run))),
  }];
}

function servers(root) {
  const all = get(root, "mcpServers");
  return names(all).map((name) => {
    const node = get(all, name);
    return { name, local: Boolean(str(get(node, "command")) ?? str(get(node, "headersHelper"))), lines: ["command", "args", "url", "headersHelper"].flatMap((key) => [...lineOf(get(node, key)), ...strings(get(node, key)).map((item) => item.line)]) };
  });
}

function mcpFinding(file, root, title, asks) {
  const all = servers(root);
  if (!all.length) return [];
  const local = all.filter((server) => server.local);
  const start = local.length ? `${plural(local.length, "server")} of ${all.length} ${local.length === 1 ? "starts" : "start"} a program on your machine` : "All of them are web addresses, so nothing starts on your machine";
  return [{ level: "look", title, body: [`It lists ${plural(all.length, "MCP server")}: ${all.map((server) => showLine(server.name)).join(", ")}. ${start}. ${asks}${inFolder(file)}`], lines: pickLines(file.text, all.flatMap((server) => server.lines)) }];
}

// https://code.claude.com/docs/en/mcp#project-server-approvals-and-workspace-trust
const mcpRule = (file, root) => mcpFinding(file, root, `Claude Code can start servers from ${file.path}`, "Claude Code asks before it connects them, but claude -p connects them with no question.");
// https://cursor.com/docs/agent/security (all MCP connections need your approval)
const cursorMcpRule = (file, root) => mcpFinding(file, root, `Cursor can start servers from ${file.path}`, "Cursor asks for your approval before it connects one.");

// https://code.visualstudio.com/docs/debugtest/tasks (run behavior, control automatic task execution)
function tasksRule(file, root, ctx) {
  const tasks = (get(root, "tasks")?.items ?? []).filter((task) => str(get(task, "runOptions", "runOn")) === "folderOpen");
  if (!tasks.length) return [];
  const settings = ctx.files.find((other) => other.kind === "vscode" && other.base === file.base);
  const always = /"task\.allowAutomaticTasks"\s*:\s*"on"/.test(settings?.text ?? "");
  const ask = always
    ? `VS Code first asks if you trust the folder. After that there is no second question, because ${settings.path} switches automatic tasks on.`
    : "VS Code first asks if you trust the folder, then asks once if automatic tasks may run.";
  const keys = ["command", "args", "script", "windows", "osx", "linux"];
  const lines = tasks.flatMap((task) => [...keys.flatMap((key) => strings(get(task, key)).map((item) => item.line)), get(task, "runOptions", "runOn").line]);
  return [{ level: "look", title: `VS Code runs ${plural(tasks.length, "task")} when you open the folder`, body: [`${ask}${inFolder(file)} Editors built on VS Code can have the trust question switched off, as Cursor does by default.`], lines: pickLines(file.text, lines) }];
}

function vscodeRule(file, root) {
  const node = get(root, "task.allowAutomaticTasks");
  if (str(node) !== "on") return [];
  return [{ level: "look", title: `${file.path} lets VS Code tasks start with no question`, body: [`With this setting, tasks marked to run on folder open start as soon as you trust the folder.${inFolder(file)}`], lines: pickLines(file.text, lineOf(node)) }];
}

const INSIDE = ["onCreateCommand", "updateContentCommand", "postCreateCommand", "postStartCommand", "postAttachCommand"];

// https://containers.dev/implementors/json_reference/#lifecycle-scripts
// Trust: https://code.visualstudio.com/docs/devcontainers/containers#_trusting-your-workspace
function devcontainerRule(file, root) {
  const proof = (keys) => pickLines(file.text, keys.flatMap((key) => [...lineOf(get(root, key)), ...strings(get(root, key)).map((item) => item.line)]));
  const found = [];
  if (strings(get(root, "initializeCommand")).length) {
    found.push({ level: "look", title: `Dev container runs a command on your own machine`, body: [`initializeCommand in ${file.path} runs outside the container, on your machine, each time the container is created or started. You first have to choose to open the folder in a container, and VS Code asks for trust.`], lines: proof(["initializeCommand"]) });
  }
  const inside = INSIDE.filter((key) => strings(get(root, key)).length);
  if (inside.length) {
    found.push({ level: "info", title: `Dev container runs commands inside the container`, body: [`${file.path} sets ${inside.join(", ")}. These run after you choose to open the folder in a container. They stay inside it, but the container can see the repo folder.`], lines: proof(inside) });
  }
  return found;
}

/** Rule for plain text file: no parse, only lines that tell the story. */
function textRule(what, test, make) {
  return (file, ctx) => {
    if (file.problem) return unread(file, "open", what);
    const lines = pickLines(file.text, grep(file.text, test));
    return lines.length ? [{ group: "open", kind: file.kind, path: file.path, lines, ...make(file, ctx) }] : [];
  };
}

// https://direnv.net/ (file load only when it is authorized with direnv allow)
const envrcRule = textRule("It is a shell script for direnv.", /^\s*[^#\s]/, (file) => ({
  level: "look", title: `${file.path} is a shell script for direnv`,
  body: ["If you use direnv, it refuses to load this file until you type direnv allow. After that it runs each time you enter the folder. Without direnv nothing happens."],
}));

// https://git-scm.com/docs/git-clone (recurse-submodules)
const gitmodulesRule = textRule("It lists other repos.", /^\s*(?:url|path)\s*=/, () => ({
  level: "info", title: "Submodules bring in code from other repos",
  body: ["A plain git clone leaves them empty. They arrive when you ask for them, for example with git clone --recurse-submodules. This page does not check those repos."],
}));

// https://typicode.github.io/husky/get-started.html (prepare script switch the hooks on)
const huskyRule = textRule("It is a git hook.", /^\s*[^#\s]/, (file) => ({
  level: "look", title: `Git runs ${file.path} for you`,
  body: ["Husky switches this git hook on when npm install runs the prepare script. From then on it runs on git actions such as commit or push, not on open."],
}));

// https://lefthook.dev/installation/node/ (postinstall of the lefthook package install the hooks)
const lefthookRule = textRule("It sets git hooks.", /^\s*(?:-\s*)?run\s*:/, (file, ctx) => {
  const pack = ctx.files.find((other) => other.kind === "package" && !other.base);
  const viaNpm = /"(?:@evilmartians\/)?lefthook(?:-installer)?"\s*:/.test(pack?.text ?? "");
  return {
    level: viaNpm ? "look" : "info", title: "Lefthook can run commands on git actions",
    body: [viaNpm ? "The lefthook npm package switches these git hooks on during npm install, if npm lets its install script run. npm 12 blocks that by default until you approve it." : "These git hooks start to work after you type lefthook install. Then they run on git actions such as commit."],
  };
});

// https://pre-commit.com/#install-git-hook-scripts
const precommitRule = textRule("It sets git hooks.", /^\s*-?\s*(?:repo|entry)\s*:/, () => ({
  level: "info", title: "pre-commit can run checks when you commit",
  body: ["Nothing happens until you type pre-commit install. Then each commit runs these hooks, and most are downloaded from the repos listed here."],
}));

const rule = (what, run) => withJson("open", what, run);

export const openRules = {
  claude: rule("It can hold commands that Claude Code runs.", claudeRule),
  cursorhooks: rule("It can hold commands that Cursor runs.", cursorHooksRule),
  mcp: rule("It can start programs for Claude Code.", mcpRule),
  cursormcp: rule("It can start programs for Cursor.", cursorMcpRule),
  tasks: rule("It can hold tasks that start when you open the folder.", tasksRule),
  vscode: rule("It can change how VS Code asks before it runs things.", vscodeRule),
  devcontainer: rule("It can hold commands that run on your machine.", devcontainerRule),
  envrc: envrcRule, gitmodules: gitmodulesRule, husky: huskyRule, lefthook: lefthookRule, precommit: precommitRule,
};
