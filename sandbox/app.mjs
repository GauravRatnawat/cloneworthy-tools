// Page of sandbox builder. No network: CSP blocks it, and this page needs none. All text goes in as text only.
import { el, mood } from "../tools.mjs";
import { buildSandbox } from "./logic.mjs";
import { showResults } from "./view.mjs";

const block = (...children) => el("fieldset", {}, ...children);

function pick(control, text, hint) {
  return el("label", { class: "pick" }, control, text, hint ? el("small", {}, hint) : "");
}

function radio(name, value, checked, text, hint) {
  const input = el("input", { type: "radio", name, value });
  if (checked) input.checked = true;
  return { node: pick(input, text, hint), input };
}

function checkbox(id, checked, text, hint) {
  const input = el("input", { type: "checkbox", id, name: id });
  input.checked = checked;
  return { node: pick(input, text, hint), input };
}

function select(id, options, chosen) {
  const node = el("select", { id, name: id });
  for (const [value, label] of options) {
    const option = el("option", { value }, label);
    if (value === chosen) option.selected = true;
    node.append(option);
  }
  return node;
}

// repo-check links here with ?repo=owner/repo and a stack from pickStack.
const params = new URLSearchParams(location.search);
const sharedRepo = params.get("repo") ?? "";
const sharedStack = (params.get("stack") ?? "generic").trim().toLowerCase();
const initialStack = ["node", "python", "go", "rust"].includes(sharedStack) ? sharedStack : "generic";

const repoLabel = el("label", { for: "repo" }, "GitHub repo");
const repoInput = el("input", {
  id: "repo",
  name: "repo",
  type: "text",
  inputmode: "url",
  autocomplete: "off",
  spellcheck: "false",
  placeholder: "owner/repo",
});
repoInput.value = sharedRepo;

const cloneMode = radio("mode", "clone", true, "Clone and build (recommended)", "Clone the repo into a fresh folder, build an image from a generated Dockerfile, then run it.");
const folderMode = radio("mode", "folder", false, "Use a folder I cloned myself", "Mount that folder read only at /work and open a shell there.");
const imageMode = radio("mode", "image", false, "Run an image by name", "Type the image name in the repo box above. The image runs its own command.");

const stackSelect = select("stack", [
  ["generic", "Generic shell box"],
  ["node", "Node.js"],
  ["python", "Python"],
  ["go", "Go"],
  ["rust", "Rust"],
], initialStack);

const networkOff = radio("network", "off", true, "Off (recommended)", "No network. The box cannot reach the internet or your network.");
const networkOn = radio("network", "on", false, "On", "Bridge network. The box can reach the internet.");

const memorySelect = select("memory", [
  ["512m", "512m"],
  ["1g", "1g"],
  ["2g", "2g"],
  ["4g", "4g"],
], "1g");

const readOnlyBox = checkbox("readonly", true, "Read only file system", "Block writes inside the box, apart from a temp folder at /tmp. Your mounted folder stays read only in folder mode.");

const portsInput = el("input", {
  id: "ports",
  name: "ports",
  type: "text",
  inputmode: "numeric",
  autocomplete: "off",
  spellcheck: "false",
  placeholder: "8080:3000",
});

const envInput = el("input", {
  id: "envnames",
  name: "envnames",
  type: "text",
  autocomplete: "off",
  spellcheck: "false",
  placeholder: "API_KEY, BASE_URL",
});

const gpuBox = checkbox("gpu", false, "Pass through a GPU", "Only if the matching host driver and Docker GPU toolkit are already installed.");

const status = el("p", { class: "hint", id: "status", "aria-live": "polite" });
const errorBox = el("div", { class: "error", id: "error", role: "alert" });
errorBox.hidden = true;

const form = el(
  "form",
  { class: "ask", id: "ask" },
  block(repoLabel, el("div", { class: "row" }, repoInput)),
  block(
    el("legend", {}, "How will you run it"),
    cloneMode.node,
    folderMode.node,
    imageMode.node,
  ),
  block(el("label", { for: "stack" }, "Language or stack"), stackSelect),
  block(
    el("legend", {}, "Internet at run time"),
    networkOff.node,
    networkOn.node,
  ),
  block(el("label", { for: "memory" }, "Memory limit"), memorySelect),
  block(readOnlyBox.node),
  block(
    el("label", { for: "ports" }, "Ports to publish (optional)"),
    portsInput,
    el("p", { class: "hint" }, "Leave empty, or type host:container like 8080:3000. Ports under 1024 are not allowed."),
  ),
  block(
    el("label", { for: "envnames" }, "Env var names (optional)"),
    envInput,
    el("p", { class: "hint" }, "Names only. NEVER type secret values here. Put real values in a .env.sandbox file on your machine."),
  ),
  block(gpuBox.node),
  el("button", { type: "submit" }, "Build my sandbox"),
  status,
  errorBox,
);

document.querySelector(".pitch").append(form);
const main = document.querySelector("main");

// The repo box does three jobs, so its label follows the mode choice.
function updateRepoLabel() {
  const mode = form.querySelector('input[name="mode"]:checked')?.value ?? "clone";
  const labels = {
    clone: ["GitHub repo", "owner/repo"],
    folder: ["Your folder name", "my-repo"],
    image: ["Docker image name", "nginx or owner/image:tag"],
  };
  const [text, placeholder] = labels[mode] ?? labels.clone;
  repoLabel.textContent = text;
  repoInput.placeholder = placeholder;
}
for (const mode of [cloneMode.input, folderMode.input, imageMode.input]) {
  mode.addEventListener("change", updateRepoLabel);
}
updateRepoLabel();

const checkedValue = (name) => form.querySelector(`input[name="${name}"]:checked`)?.value ?? "";

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const plan = buildSandbox({
    repo: repoInput.value,
    stack: stackSelect.value,
    mode: checkedValue("mode") || "clone",
    network: checkedValue("network") || "off",
    memory: memorySelect.value,
    ports: portsInput.value,
    envNames: envInput.value,
    readOnly: readOnlyBox.input.checked,
    gpu: gpuBox.input.checked,
  });
  main.replaceChildren();
  if (plan.errors?.length) {
    const text = plan.errors.join(" ");
    errorBox.textContent = text;
    errorBox.hidden = false;
    const repoBad = /repo|image|folder/i.test(text);
    repoInput.toggleAttribute("aria-invalid", repoBad);
    mood("warn");
    status.textContent = "Fix those problems, then build again.";
    if (repoBad) repoInput.focus();
    else if (/port/i.test(text)) portsInput.focus();
    return;
  }
  errorBox.hidden = true;
  errorBox.textContent = "";
  repoInput.removeAttribute("aria-invalid");
  const heading = showResults(main, plan);
  mood("good");
  const what = plan.imageName ? ` for ${plan.imageName}` : "";
  status.textContent = `Your sandbox commands${what} are ready below. Copy them in order, and read the limits before you run them.`;
  heading.focus();
});
