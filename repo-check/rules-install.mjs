// What run by itself when you install or build the repo.
import { get, parseJsonc, str, strings } from "./jsonc.mjs";
import { showLine } from "./hidden.mjs";

/** Lines of text by number, each only once, cleaned for showing. */
export function pickLines(text, numbers, max = 12) {
  const all = text.split(/\r\n|\n|\r/);
  return [...new Set(numbers)].sort((a, b) => a - b).slice(0, max).map((line) => ({ line, text: showLine(all[line - 1] ?? "") }));
}

/** Numbers of lines that match. */
export const grep = (text, test) => text.split(/\r\n|\n|\r/).flatMap((line, i) => (test.test(line) ? [i + 1] : []));

/** File is there but we could not read it. Say so, never stay silent. */
export function unread(file, group, what) {
  return [{ group, kind: file.kind, level: "look", title: `${file.path} was not checked`, path: file.path, lines: [], body: [file.problem, `${what} Open the file and read it yourself.`] }];
}

/** Parse JSON file, then give root to rule. Broken file become a finding. */
export function withJson(group, what, rule) {
  return (file, ctx) => {
    if (file.problem) return unread(file, group, what);
    let root;
    try {
      root = parseJsonc(file.text);
    } catch (error) {
      return unread({ ...file, problem: `The file is there, but this page could not read its JSON: ${error.message}.` }, group, what);
    }
    return rule(file, root, ctx).map((finding) => ({ group, kind: file.kind, path: file.path, ...finding }));
  };
}

// Order and timing: https://docs.npmjs.com/cli/v12/using-npm/scripts (npm install, prepare, dependencies)
const NPM_SCRIPTS = {
  preinstall: "before the dependencies are downloaded",
  install: "after the dependencies are in place",
  postinstall: "after the dependencies are in place",
  prepublish: "near the end of the install",
  preprepare: "near the end of the install",
  prepare: "last, and also when another project installs this repo straight from git",
  postprepare: "at the very end of the install",
  dependencies: "each time npm changes the node_modules folder",
};

const MAX_STARS = 4; // hostile glob with many stars can freeze the regex engine

/** "packages/*" and friends to a test on folder path. */
function globTest(globs) {
  const toRegex = (glob) => (glob.split("*").length > MAX_STARS * 2 ? /^/ : new RegExp(`^${glob.replace(/^\.\//, "").replace(/\/+$/, "").replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*\/?|\*|\?/g, (sign) => (sign === "*" ? "[^/]*" : sign === "?" ? "[^/]" : ".*"))}$`, "i"));
  const yes = globs.filter((glob) => !glob.startsWith("!")).map(toRegex);
  const no = globs.filter((glob) => glob.startsWith("!")).map((glob) => toRegex(glob.slice(1)));
  return (folder) => yes.some((test) => test.test(folder)) && !no.some((test) => test.test(folder));
}

/** Folders that root npm install also run scripts for. https://docs.npmjs.com/cli/v12/using-npm/workspaces */
export function npmMembers(file, pnpm) {
  // pnpm keep the list in own file. https://pnpm.io/pnpm-workspace_yaml
  const block = /^packages:[ \t]*\r?\n((?:[ \t]*(?:-.*|#.*)?\r?\n)*)/m.exec(`${pnpm?.text ?? ""}\n`)?.[1] ?? "";
  const list = [...block.matchAll(/^[ \t]*-[ \t]*["']?([^"'\s#]+)/gm)].map((match) => match[1]);
  const pnpmTest = globTest(list);
  const npmTest = fromPackage(file);
  return (folder) => pnpmTest(folder) || npmTest(folder);
}

function fromPackage(file) {
  if (!file?.text) return () => false;
  try {
    const spaces = get(parseJsonc(file.text), "workspaces");
    return globTest(strings(spaces?.items ? spaces : get(spaces, "packages")).map((item) => item.value));
  } catch {
    return () => false; // package rule report the broken file, here is nothing to add
  }
}

/** https://doc.rust-lang.org/cargo/reference/workspaces.html */
export function cargoMembers(file) {
  const list = /^\s*members\s*=\s*\[([^\]]*)\]/m.exec(tomlPart(file?.text ?? "", "workspace").text);
  return globTest([...(list?.[1] ?? "").matchAll(/["']([^"']+)["']/g)].map((match) => match[1]));
}

/** One [name] part of a TOML file, and the line it start on. */
export function tomlPart(text, name) {
  const lines = text.split(/\r\n|\n|\r/).map((line) => line.replace(/^\s*#.*$/, ""));
  const start = lines.findIndex((line) => line.replace(/\s|#.*$/g, "") === `[${name}]`);
  if (start < 0) return { text: "", line: 0 };
  const size = lines.slice(start + 1).findIndex((line) => /^\s*\[{1,2}[\w."' -]+\]{1,2}\s*(#.*)?$/.test(line));
  return { text: lines.slice(start, size < 0 ? undefined : start + 1 + size).join("\n"), line: start + 1 };
}

/** File in the repo that command start, so visitor can open it. */
function scriptIn(command, file, paths) {
  for (const word of command.split(/[\s;&|"'()]+/)) {
    const clean = word.replace(/^\.\//, "");
    const path = file.base ? `${file.base}/${clean}` : clean;
    const hit = [path, `${path}.js`, `${path}.cjs`, `${path}.mjs`].find((name) => clean && /\.\w+$/.test(name) && paths.has(name));
    if (hit) return hit;
  }
  return undefined;
}

function packageRule(file, root, ctx) {
  const scripts = get(root, "scripts");
  const hits = Object.keys(NPM_SCRIPTS).flatMap((name) => (str(get(scripts, name)) ? [{ name, node: get(scripts, name) }] : []));
  if (!hits.length) return [];
  const names = hits.map((hit) => hit.name);
  const runs = !file.base || ctx.npm(file.base);
  const where = !file.base ? "npm install in a clone of this repo runs" : runs
    ? "This folder is a workspace, so an install in the root of the repo also runs" : `Only when you run npm install inside ${file.base}, npm runs`;
  return [{
    level: runs ? "stop" : "look",
    title: `Install runs ${names.join(", ")}${file.base ? ` in ${file.base}` : ""}`,
    body: [
      `${where} ${hits.map(({ name }) => `${name} ${NPM_SCRIPTS[name]}`).join("; ")}.`,
      "This is often normal, such as a build step or git hook setup. Read the command. To install without it, use npm install --ignore-scripts.",
    ],
    lines: pickLines(file.text, hits.flatMap(({ node }) => [node.keyLine, node.line])),
    script: hits.map(({ node }) => scriptIn(str(node), file, ctx.paths)).find(Boolean),
  }];
}

// npm: https://docs.npmjs.com/cli/v12/configuring-npm/npm-extension  pnpm: https://pnpm.io/pnpmfile
function npmCodeRule(file) {
  const tool = /pnpmfile/i.test(file.path) ? "pnpm" : "npm";
  const extra = tool === "npm" ? " npm ci does not run it." : "";
  return [{
    group: "install", kind: file.kind, path: file.path, level: "stop", title: `${tool} install runs ${file.path}`,
    body: [`${tool} loads this JavaScript file from the root of the repo while it works out the dependencies.${extra} Teams use it to patch the dependency list. Read the whole file.`, file.problem].filter(Boolean),
    lines: file.text ? pickLines(file.text, grep(file.text, /\S/), 8) : [],
  }];
}

// https://docs.npmjs.com/cli/v12/using-npm/scripts#npm-install (binding.gyp in the root of the package)
function gypRule(file, ctx) {
  const pack = ctx.files.find((other) => other.kind === "package" && other.base === file.base);
  let own = false;
  try {
    const scripts = pack?.text && get(parseJsonc(pack.text), "scripts");
    own = Boolean(scripts && (str(get(scripts, "install")) || str(get(scripts, "preinstall"))));
  } catch {
    own = false; // package rule report the broken file
  }
  if (own) return []; // own install script win, and package rule show it
  const runs = !file.base || ctx.npm(file.base);
  return [{
    group: "install", kind: file.kind, path: file.path, level: runs ? "stop" : "look", title: `npm install compiles native code from ${file.path}`,
    body: ["The file is enough: with no install or preinstall script, npm runs node-gyp rebuild by itself. Normal for packages with C or C++ code. A gyp file can also run commands.", file.problem].filter(Boolean),
    lines: file.text ? pickLines(file.text, grep(file.text, /<!@?\(|["']actions?["']|target_name/), 6) : [],
  }];
}

const PY_LOUD = /\b(?:subprocess|os\.system|os\.popen|urllib|requests\.|socket|exec\(|eval\(|base64|cmdclass|__import__)/;
const RS_LOUD = /Command::new|std::process|reqwest|ureq|TcpStream|include_bytes|env::var|fs::write/;

function codeLines(file, loud, start) {
  if (!file.text) return [];
  const hits = grep(file.text, loud);
  return pickLines(file.text, hits.length ? hits : grep(file.text, start).slice(0, 1), 8);
}

const readNote = (file, lines) => (file.problem ? file.problem : lines.length ? "The lines below are where to start reading. The whole file runs, not only these." : "The whole file runs, so read all of it.");

/** Name of build backend, or undefined. No [build-system] mean setuptools.
 *  https://pip.pypa.io/en/stable/reference/build-system/#fallback-behaviour */
function backendOf(file) {
  const part = tomlPart(file?.text ?? "", "build-system");
  const name = /^\s*build-backend\s*=\s*["']([^"']+)["']/m.exec(part.text)?.[1];
  return { name: name ?? "setuptools.build_meta:__legacy__", part, named: Boolean(name) };
}

function setupRule(file, ctx) {
  const toml = ctx.files.find((other) => other.kind === "pyproject" && other.base === file.base);
  const backend = backendOf(toml);
  const base = { group: "install", kind: file.kind, path: file.path };
  // Own backend may still call setuptools, so only known other tool mean setup.py is not used.
  if (KNOWN.test(backend.name) && !/^setuptools\b/.test(backend.name)) {
    return [{ ...base, level: "info", title: `${file.path} is there, but pip does not use it`, body: [`pyproject.toml says to build with ${showLine(backend.name)}. setup.py runs only if somebody starts it by hand.`], lines: [] }];
  }
  const lines = codeLines(file, PY_LOUD, /\bsetup\(/);
  return [{
    ...base, level: file.base ? "look" : "stop", title: `pip install runs ${file.path}`, lines,
    body: [`pip runs this Python file to build the package ${file.base ? `when you install the ${file.base} folder` : "when you run pip install on the repo or a clone of it"}. Many older Python projects work this way.`, readNote(file, lines)],
  }];
}

// Common build tools from https://packaging.python.org/en/latest/tutorials/packaging-projects/ and their own docs.
const KNOWN = /^(?:setuptools\.build_meta(?::__legacy__)?|hatchling\.build|flit_core\.buildapi|poetry\.core\.masonry\.api|pdm\.backend|maturin|scikit_build_core\.build|mesonpy|uv_build)$/;

function pyprojectRule(file) {
  if (file.problem) return unread(file, "install", "It can name code that pip runs during an install.");
  const { name, part, named } = backendOf(file);
  const base = { group: "install", kind: file.kind, path: file.path };
  const level = file.base ? "look" : "stop";
  const when = file.base ? `when you install the ${file.base} folder` : "when you run pip install on the repo";
  const at = (test) => grep(part.text, test).map((line) => line + part.line - 1);
  const found = [];
  // backend-path point to build code inside the repo. https://setuptools.pypa.io/en/latest/build_meta.html
  if (/^\s*backend-path\s*=/m.test(part.text)) {
    found.push({ ...base, level, title: `pip install runs build code from this repo`, body: [`backend-path in ${file.path} points pip to a build tool inside the repo. It runs ${when}. Read the files in that folder.`], lines: pickLines(file.text, at(/build-backend|backend-path/)) });
  } else if (named && !KNOWN.test(name)) {
    found.push({ ...base, level: "look", title: `${file.path} uses a build tool we do not know`, body: [`pip downloads and runs ${showLine(name)} ${when}. It may be fine. Look the name up before you install.`], lines: pickLines(file.text, at(/build-backend|requires/)) });
  }
  // https://hatch.pypa.io/latest/plugins/build-hook/custom/
  const hook = grep(file.text, /^\s*\[tool\.hatch\.build\.(?:targets\.[\w-]+\.)?hooks\.custom\]/);
  if (hook.length) found.push({ ...base, level, title: `pip install runs a Hatch build hook`, body: [`A custom hook runs Python from this repo ${when}. The file is hatch_build.py unless the path line says something else.`], lines: pickLines(file.text, hook.flatMap((line) => [line, line + 1])) });
  return found;
}

// https://doc.rust-lang.org/cargo/reference/manifest.html#the-build-field
function cargoRule(file) {
  if (file.problem) return unread(file, "install", "It can name a build script.");
  const part = tomlPart(file.text, "package");
  const name = /^\s*build\s*=\s*["']([^"']+)["']/m.exec(part.text)?.[1];
  if (!name || name.toLowerCase() === "build.rs") return [];
  return [{ group: "install", kind: "buildrs", path: file.path, level: "stop", title: `cargo build runs ${showLine(name)}`, body: ["Cargo compiles and runs this build script before it builds the package."], lines: pickLines(file.text, grep(part.text, /^\s*build\s*=/).map((line) => line + part.line - 1)) }];
}

// https://doc.rust-lang.org/cargo/reference/build-scripts.html  editor: https://rust-analyzer.github.io/book/security.html
function buildrsRule(file, ctx) {
  const toml = !file.base && ctx.files.find((other) => other.kind === "cargo");
  if (toml?.text && /^\s*build\s*=\s*(?:false|["'](?!build\.rs["']))/m.test(tomlPart(toml.text, "package").text)) return [];
  const runs = !file.base || ctx.cargo(file.base);
  const lines = codeLines(file, RS_LOUD, /fn main/);
  return [{
    group: "install", kind: file.kind, path: file.path, level: runs ? "stop" : "look", title: `cargo build runs ${file.path}`, lines,
    body: [
      `Cargo compiles and runs this file before it builds the ${file.base ? `crate in ${file.base}` : "package"}. cargo install and cargo test do the same. The rust-analyzer editor plugin runs build scripts by default too. Common in crates that wrap C code.`,
      readNote(file, lines),
    ],
  }];
}

export const installRules = {
  pnpmspace: () => [], // only feed npmMembers
  package: withJson("install", "It can hold scripts that npm runs during an install.", packageRule),
  npmcode: npmCodeRule, gyp: gypRule, setup: setupRule, pyproject: pyprojectRule, cargo: cargoRule, buildrs: buildrsRule,
};
