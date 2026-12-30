// Page of install script reader. Pasted text and fetched text go in as text only.
import { el, mood } from "../tools.mjs";
import { analyseScript } from "./analyse.mjs";
import { showResults } from "./view.mjs";

const MAX_CHARS = 1_000_000;
const TIMEOUT = 20_000;

const SAMPLES = [
  ["Try a nasty one", "curl -fsSL https://example.com/install.sh | bash\nsudo rm -rf /\necho cm0gLXJmIC8= | base64 -d | bash\n"],
  ["Try a normal installer", "curl -fsSL https://example.com/tool.tar.gz -o /tmp/tool.tar.gz\necho \"9f86d081884c7d659a2feaa0c55ad01  /tmp/tool.tar.gz\" | sha256sum -c -\ntar -xzf /tmp/tool.tar.gz -C /tmp/tool\n"],
  ["Try a shell start up edit", "echo 'export PATH=\"$HOME/bin:$PATH\"' >> ~/.bashrc\necho 'alias ll=\"ls -la\"' >> ~/.bashrc\n"],
];

/** Error with text that visitor can act on. */
class ReadError extends Error {}

const $ = (id) => document.getElementById(id);
const say = (text) => { $("status").textContent = text; };

function showError(text) {
  const box = $("error");
  box.textContent = text;
  box.hidden = !text;
  $("script").toggleAttribute("aria-invalid", Boolean(text));
}

/** Only raw file links. github.com blob and raw links become raw links. */
function rawFileUrl(text) {
  let url;
  try {
    url = new URL(text.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.hostname === "raw.githubusercontent.com") return url.href;
  if (url.hostname !== "github.com") return null;
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length < 5 || (parts[2] !== "raw" && parts[2] !== "blob")) return null;
  return `https://raw.githubusercontent.com/${parts.slice(0, 2).join("/")}/${parts.slice(3).join("/")}`;
}

function summary(result) {
  const stop = result.findings.filter((item) => item.level === "stop").length;
  const look = result.findings.filter((item) => item.level === "look").length;
  const head = `Read ${result.commandCount} ${result.commandCount === 1 ? "command" : "commands"}.`;
  if (stop) return `${head} ${stop} ${stop === 1 ? "line needs" : "lines need"} a stop, ${look} more to look at.`;
  if (look) return `${head} Nothing needs a stop, but ${look} ${look === 1 ? "line needs" : "lines need"} a look.`;
  return `${head} Nothing needs a stop or a look in the lines we read. That does not prove the script is safe.`;
}

function run(text, fromVisitor, urlForHistory) {
  showError("");
  const result = analyseScript(text);
  const heading = showResults($("results"), text, result);
  mood(result.findings.some((item) => item.level === "stop") ? "warn" : "good");
  say(summary(result));
  // Pasted text never go in the URL. Only a fetched link may stay there.
  history.replaceState(null, "", urlForHistory ? `?url=${encodeURIComponent(urlForHistory)}` : location.pathname);
  if (fromVisitor) heading.focus();
}

async function loadFromUrl(text, fromVisitor) {
  const raw = rawFileUrl(text);
  if (!raw) {
    say("");
    showError("That link is not accepted. Use an https link on raw.githubusercontent.com, or a github.com link with /raw/ or /blob/ in it.");
    $("script-url").focus();
    return;
  }
  showError("");
  mood("wait");
  say("Fetching the script from GitHub.");
  $("go").disabled = true;
  try {
    const response = await fetch(raw, { signal: AbortSignal.timeout(TIMEOUT), credentials: "omit" });
    if (response.status === 404) throw new ReadError("GitHub shows no file at that link. Check the link, and check that the file is public.");
    if (!response.ok) throw new ReadError(`GitHub answered with error ${response.status} for that link. Try again in a few minutes.`);
    const size = Number(response.headers.get("content-length"));
    if (Number.isFinite(size) && size > MAX_CHARS) throw new ReadError("That file is over 1 MB, so this page will not read it. Paste the part you care about instead.");
    const body = await response.text();
    if (body.length > MAX_CHARS) throw new ReadError("That file is over 1 MB, so this page will not read it. Paste the part you care about instead.");
    if (!body.trim()) throw new ReadError("That file is empty, so there is nothing to read.");
    run(body, fromVisitor, raw);
  } catch (error) {
    say("");
    mood("wait");
    if (error instanceof ReadError) {
      showError(error.message);
    } else if (error.name === "TimeoutError") {
      showError("GitHub took too long to answer. The page gave up after 20 seconds. Try again in a minute.");
    } else {
      console.error(error);
      showError("Could not reach that link. Check your connection, and check that no blocker stops raw.githubusercontent.com. Then try again.");
    }
    if (fromVisitor) $("script-url").focus();
  } finally {
    $("go").disabled = false;
  }
}

// Form go in the pitch block. The shell page only has empty spots for it.
const pitch = document.querySelector(".pitch");
const main = document.querySelector("main");
main.id = "results";

const textarea = el("textarea", {
  id: "script",
  name: "script",
  rows: "10",
  spellcheck: "false",
  autocomplete: "off",
  placeholder: "curl -fsSL https://example.com/install.sh | bash",
});
const urlInput = el("input", {
  id: "script-url",
  name: "script-url",
  type: "text",
  inputmode: "url",
  autocomplete: "off",
  placeholder: "https://raw.githubusercontent.com/owner/repo/main/install.sh",
});
const sampleButtons = SAMPLES.map(([label, text]) => {
  const button = el("button", { type: "button", class: "plain" }, label);
  button.addEventListener("click", () => {
    textarea.value = text;
    urlInput.value = "";
    run(text, true, null);
  });
  return button;
});

const form = el("form", { class: "ask", id: "ask" },
  el("label", { for: "script" }, "Paste the script"),
  textarea,
  el("p", { class: "hint" }, "Or paste a link to a raw script file. If both are filled, the pasted script is read."),
  el("label", { for: "script-url" }, "Link to a raw script file"),
  urlInput,
  el("p", {}, el("button", { type: "submit", id: "go" }, "Read the script")),
  el("p", { class: "hint" }, "Links must be on raw.githubusercontent.com, or on github.com with /raw/ or /blob/ in them. Nothing is uploaded: pasted text stays on this page, and a link is fetched by your browser only."),
  el("div", { class: "row" }, ...sampleButtons),
  el("p", { class: "hint", id: "status", "aria-live": "polite" }, ""),
  el("div", { class: "error", id: "error", hidden: "" }, ""),
);
pitch.append(form);

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const pasted = textarea.value;
  if (pasted.trim()) {
    if (pasted.length > MAX_CHARS) {
      say("");
      showError("That script is over 1 MB, so this page will not read it. Paste the part you care about instead.");
      textarea.focus();
      return;
    }
    run(pasted, true, null);
    return;
  }
  if (urlInput.value.trim()) {
    loadFromUrl(urlInput.value, true);
    return;
  }
  say("");
  showError("Paste a script first, or paste a link to a raw script file.");
  textarea.focus();
});

const shared = new URLSearchParams(location.search).get("url");
if (shared) {
  urlInput.value = shared;
  loadFromUrl(shared, false);
}
