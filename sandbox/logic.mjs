// Pure part of sandbox builder: turn choices into docker commands. No network, no page.

export const STACK_IMAGES = {
  node: "node:20-alpine",
  python: "python:3.12-slim",
  go: "golang:1.22-alpine",
  rust: "rust:1-slim",
  generic: "alpine:3.20",
};

const MEMORIES = ["512m", "1g", "2g", "4g"];
const MODES = ["clone", "folder", "image"];
const OWNER_PART = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const NAME_PART = /^[A-Za-z0-9_.\-]+$/;
const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;

const asText = (value) => (typeof value === "string" ? value : value == null ? "" : String(value));
const short = (text) => text.slice(0, 80);

function boolValue(value, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (["true", "yes", "on", "1"].includes(text)) return true;
    if (["false", "no", "off", "0", ""].includes(text)) return false;
    return fallback;
  }
  return Boolean(value);
}

function normaliseStack(raw, warnings) {
  const text = asText(raw).trim().toLowerCase();
  if (!text || text === "other" || text === "auto") return "generic";
  if (Object.hasOwn(STACK_IMAGES, text)) return text;
  warnings.push(`Stack "${short(text)}" is not known, so this builder used the generic shell box. Pick node, python, go or rust for the matching tools.`);
  return "generic";
}

/** Folder friendly name: lowercase, only a-z, 0-9, dash and underscore. */
function sanitiseFolder(name) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9\-_]+/g, "-")
    .replace(/[-_]+/g, (run) => (run.includes("_") && !run.includes("-") ? run : "-"))
    .replace(/^[-_]+|[-_]+$/g, "");
}

function githubParts(text) {
  const clean = text
    .trim()
    .replace(/^git@github\.com:/i, "")
    .replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, "")
    .split(/[?#]/)[0]
    .replace(/\/$/, "")
    .replace(/\.git$/i, "");
  return clean.split("/").filter(Boolean);
}

const validNamePart = (part) => NAME_PART.test(part) && !/^\.+$/.test(part);

function parsePorts(raw, errors) {
  const tokens = (Array.isArray(raw) ? raw.flatMap((value) => asText(value).split(/[\s,]+/)) : asText(raw).split(/[\s,]+/))
    .map((token) => token.trim())
    .filter(Boolean);
  const ports = [];
  for (const token of tokens) {
    const match = /^(\d+)(?::(\d+))?$/.exec(token);
    const host = match ? Number(match[1]) : NaN;
    const container = match?.[2] ? Number(match[2]) : host;
    if (!match || host < 1024 || host > 65535 || container < 1024 || container > 65535) {
      errors.push(`Port "${short(token)}" is not usable. Type each port from 1024 to 65535, like 8080:3000.`);
      continue;
    }
    ports.push({ host, container });
  }
  return ports;
}

function parseEnvNames(raw, warnings) {
  const tokens = (Array.isArray(raw) ? raw.flatMap((value) => asText(value).split(/[\s,]+/)) : asText(raw).split(/[\s,]+/))
    .map((token) => token.trim())
    .filter(Boolean);
  const valid = [];
  const dropped = [];
  for (const token of tokens) {
    if (ENV_NAME.test(token)) {
      if (!valid.includes(token)) valid.push(token);
    } else if (!dropped.includes(token)) dropped.push(token);
  }
  if (dropped.length) {
    warnings.push(`Left out env name(s) that are not plain KEY_NAME names: ${dropped.map(short).join(", ")}. Only A to Z, digits and underscore are kept, and a name must start with a letter or underscore.`);
  }
  return { valid, dropped };
}

/** True when text looks like a docker image reference with no shell tricks in it. */
function validImage(text) {
  if (!text || text.length > 255 || /[^a-z0-9._\-/:@]/.test(text)) return false;
  const parts = text.split("@");
  if (parts.length > 2) return false;
  let name = parts[0];
  if (parts.length === 2 && !/^sha256:[a-f0-9]{64}$/.test(parts[1])) return false;
  const lastSlash = name.lastIndexOf("/");
  const lastColon = name.lastIndexOf(":");
  if (lastColon > lastSlash) {
    const tag = name.slice(lastColon + 1);
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.\-]{0,127}$/.test(tag)) return false;
    name = name.slice(0, lastColon);
  }
  if (!name || name.startsWith("/") || name.endsWith("/") || name.includes("//") || name.includes("..")) return false;
  return name.split("/").every((segment, i) => {
    const host = i === 0 ? segment.split(":") : [segment];
    if (host.length > 2) return false;
    if (host.length === 2 && (!/^\d+$/.test(host[1]) || Number(host[1]) < 1 || Number(host[1]) > 65535)) return false;
    return /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/.test(host[0]);
  });
}

function hasTagOrDigest(text) {
  const name = text.split("@")[0];
  return text.includes("@") || name.lastIndexOf(":") > name.lastIndexOf("/");
}

function dockerfileFor(stack) {
  const lines = [`FROM ${STACK_IMAGES[stack]}`, "WORKDIR /work", "COPY . ."];
  if (stack === "node") lines.push("RUN if [ -f package-lock.json ]; then npm ci --ignore-scripts; elif [ -f package.json ]; then npm install --ignore-scripts; fi");
  if (stack === "python") lines.push("RUN if [ -f requirements.txt ]; then pip install --no-cache-dir -r requirements.txt; fi");
  if (stack === "go") lines.push("RUN if [ -f go.mod ]; then go build -o /usr/local/bin/sandbox-app .; fi");
  if (stack === "rust") lines.push("RUN if [ -f Cargo.toml ]; then cargo build --release; fi");
  lines.push('CMD ["sh"]');
  return `${lines.join("\n")}\n`;
}

const SHELL_HINTS = {
  node: "Try npm start, or node . if that is how this repo runs.",
  python: "Try python main.py, or the entry file this repo uses.",
  go: "Try go run ., or /usr/local/bin/sandbox-app if the build step made it.",
  rust: "Try cargo run, or the file under target/release that the build made.",
  generic: "This small image has only basic shell tools. Pick a language stack above if you need its tools.",
};

/**
 * Turn choices into docker commands. Bad input gives errors and empty commands.
 * Input: {repo, stack, mode, network, memory, cpu, ports, envNames, readOnly, gpu, image?}
 * Give: {dockerfile, build, run, notes, warnings, errors, folder, repoName, imageName, stack, mode}
 */
export function buildSandbox(input = {}) {
  const warnings = [];
  const errors = [];
  const modeText = asText(input.mode).trim().toLowerCase() || "clone";
  const mode = MODES.includes(modeText) ? modeText : null;
  if (!mode) errors.push("Pick how you will run it: clone and build, your own folder, or an image name.");
  const stack = normaliseStack(input.stack, warnings);

  let network = "off";
  const networkRaw = input.network === true ? "on" : input.network === false ? "off" : asText(input.network).trim().toLowerCase();
  if (!networkRaw || ["off", "none", "no"].includes(networkRaw)) network = "off";
  else if (["on", "bridge", "yes"].includes(networkRaw)) network = "on";
  else errors.push("Internet at run time must be off or on.");

  const memory = asText(input.memory).trim().toLowerCase() || "1g";
  if (!MEMORIES.includes(memory)) errors.push(`Memory must be one of ${MEMORIES.join(", ")}.`);

  let cpu = 2;
  if (input.cpu !== undefined && input.cpu !== null && input.cpu !== "") {
    const cpuText = typeof input.cpu === "number" ? String(input.cpu) : asText(input.cpu).trim();
    if (!/^\d+(?:\.\d+)?$/.test(cpuText) || Number(cpuText) <= 0 || Number(cpuText) > 64) {
      errors.push("CPUs must be a number bigger than 0 and no more than 64, like 2 or 0.5.");
    } else cpu = Number(cpuText);
  }
  const cpuText = String(cpu);
  const readOnly = boolValue(input.readOnly, true);
  const gpu = boolValue(input.gpu, false);
  const ports = parsePorts(input.ports, errors);
  const envNames = parseEnvNames(input.envNames, warnings);

  const repoRaw = asText(input.repo).trim();
  const imageRaw = asText(input.image).trim() || repoRaw;
  let folder = "";
  let repoName = "";
  let mountFolder = "";
  let cloneUrl = "";
  let imageRef = "";

  if (mode === "clone") {
    const parts = githubParts(repoRaw);
    if (!repoRaw) errors.push("Type a repo as owner/repo, like facebook/react.");
    else if (parts.length !== 2) errors.push("That does not look like owner/repo. Type it with one slash, like facebook/react.");
    else if (!OWNER_PART.test(parts[0]) || !validNamePart(parts[1])) errors.push("Repo names can only have letters, numbers, dot, dash and underscore. The owner part must start and end with a letter or number.");
    else {
      repoName = parts[1];
      folder = sanitiseFolder(repoName);
      if (!folder) errors.push("That repo name gives no usable folder name. Try another repo.");
      else cloneUrl = `https://github.com/${parts[0]}/${repoName}.git`;
    }
  } else if (mode === "folder") {
    if (!repoRaw) {
      mountFolder = "my-repo";
      repoName = "my-repo";
      folder = "my-repo";
    } else {
      const partsAll = githubParts(repoRaw);
      const segment = partsAll.at(-1) ?? "";
      const badPath = repoRaw.startsWith("/") || repoRaw.includes("\\") || partsAll.includes("..") || partsAll.slice(1).includes(".");
      if (badPath || !validNamePart(segment)) errors.push("Type just the folder name, like my-repo. It can have letters, numbers, dot, dash and underscore.");
      else {
        mountFolder = segment;
        repoName = segment;
        folder = sanitiseFolder(segment);
      }
    }
  } else if (mode === "image") {
    if (!imageRaw) errors.push("Type an image name, like nginx or owner/image:tag.");
    else if (!validImage(imageRaw)) errors.push(`Image name "${short(imageRaw)}" has characters Docker does not allow. Use lowercase letters, numbers, dot, dash and slash, with a colon and tag if you want one, and no spaces.`);
    else imageRef = imageRaw;
  }

  const imageName = mode === "clone" && folder ? `sandbox-${folder}` : mode === "folder" ? STACK_IMAGES[stack] : imageRef;
  const empty = { dockerfile: "", build: "", run: "", notes: [], warnings, errors, folder, repoName, imageName, stack, mode: modeText };
  if (errors.length) return empty;

  const dockerfile = mode === "clone" ? dockerfileFor(stack) : "";
  const build = mode === "clone"
    ? [`git clone ${cloneUrl} ${folder}`, `cd ${folder}`, "# Save the Dockerfile above as ./Dockerfile in this folder, then run:", `docker build -t ${imageName} .`].join("\n")
    : "";

  const flags = [
    "docker run",
    "--rm",
    "--cap-drop ALL",
    "--security-opt no-new-privileges",
    `--memory ${memory}`,
    `--cpus ${cpuText}`,
    network === "on" ? "--network bridge" : "--network none",
  ];
  if (readOnly) flags.push("--read-only", "--tmpfs /tmp");
  if (gpu) flags.push("--gpus all");
  if (envNames.valid.length) flags.push("--env-file .env.sandbox");
  for (const port of ports) flags.push(`-p ${port.host}:${port.container}`);
  const shell = mode !== "image";
  if (mode === "folder") flags.push(`-v "$PWD/${mountFolder}:/work:ro"`, "-w /work");
  if (shell) flags.push("-it");
  flags.push(imageName);
  if (shell) flags.push("sh");
  const run = flags.join(" ");

  const notes = [];
  const note = (level, title, body) => notes.push({ level, title, body });
  if (mode === "clone") {
    note("info", "Save the Dockerfile first", `The build lines clone the repo into a fresh folder named ${folder}, then build an image from the Dockerfile. Save that Dockerfile inside the folder before the build line runs.`);
  }
  note("info", "The box deletes itself when it stops", "The remove flag takes the box away when it stops, so stopped boxes do not pile up on your machine.");
  note("info", "No extra Linux powers", "Dropping all Linux powers means code in the box gets none of the special rights Docker containers usually keep by default.");
  note("info", "No gaining new rights", "The no-new-privileges setting stops code in the box from gaining powers it does not already have, for example by using a setuid program.");
  note("info", `Memory is capped at ${memory}`, "The box can use at most this much memory. If the app runs out, pick a bigger limit above and build again. Nothing is changed yet.");
  note("info", `CPU is capped at ${cpuText}`, "The box can use at most this many CPUs, so a runaway process cannot take your whole machine.");
  if (network === "on") {
    note("look", "Network is on", "The bridge setting lets the box reach the internet. It can also reach places on your network that Docker networking allows, so turn network off when the app does not need it.");
  } else {
    note("info", "No network at run time", "With network set to none the box cannot reach the internet or your local network while it runs. Pulling or building the image happens before this run and does need network.");
  }
  if (readOnly) {
    note("info", "File system is read only", "Writes inside the box are blocked, apart from a small temp folder at /tmp that vanishes when the box stops. If an app fails because it wants to write files, that block is the likely cause.");
  } else {
    note("look", "File system can be written to", "Read only is off in this plan, so code can write inside the box file system. The box is still removed when it stops. In folder mode your folder mount stays read only either way.");
  }
  if (envNames.valid.length) {
    note("look", "Keys come from .env.sandbox", `Only key names are listed on this page: ${envNames.valid.join(", ")}. Put the real values in a file called .env.sandbox next to where you run the command. That file is read by Docker on your machine and passed into the box.`);
  }
  if (ports.length) {
    note("info", "Ports are published", `Your machine can reach the box on ${ports.map((p) => `${p.host} (forwarded to ${p.container} in the box)`).join(", ")}. No other ports are opened.`);
  }
  if (mode === "folder") {
    note("look", "Your folder is mounted read only", `The folder $PWD/${mountFolder} on your machine appears at /work in the box, read only. Read only stops writes, but the code can still read every file in that folder. Use a copy with no keys in it, not your home folder.`);
  }
  if (shell) {
    note("info", "You land in a shell in /work", `The run line ends with a shell, so you type the start command for this code by hand. ${SHELL_HINTS[stack]}`);
  } else {
    note("info", "The image runs its own command", "This run line does not add a shell at the end, so the image starts its normal command. To poke around in the image instead, add sh at the end of the line. Some images ignore that extra word.");
  }
  if (gpu) {
    note("look", "GPU is passed through", "The run line asks Docker to give the box access to your graphics card. This needs the matching host driver and toolkit, and it is a path out of the box that plain containers do not have.");
  }

  if (network === "on") warnings.push("Network is on. The box can reach the internet, and how much of your local network it can reach depends on your Docker setup. Turn it off if the app does not need it.");
  if (gpu) warnings.push("GPU access is on. This needs the matching host driver and container toolkit on your machine.");
  if (ports.length && network === "off") warnings.push("Ports are published with -p, but network is none, so your machine cannot reach them. Turn network on if you need to open the app in a browser.");
  if (envNames.valid.length) warnings.push("Create .env.sandbox yourself next to where you run the command. It holds real keys, so keep it out of git and use throwaway keys with tight limits.");
  if (mode === "folder") warnings.push(`The folder $PWD/${mountFolder} is mounted read only at /work. The code can still read every file in that folder, so use a copy with no keys in it.`);
  if (mode === "image" && !hasTagOrDigest(imageRef)) warnings.push("No tag was given, so Docker uses the latest version of that image. Pin a version tag or digest if you need the same image every time.");

  return { dockerfile, build, run, notes, warnings, errors: [], folder, repoName, imageName, stack, mode };
}
