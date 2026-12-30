// Small helpers every tool page share. Text from visitor or from repo go in as text only, never as HTML.

/** el("p", {class: "lead"}, "text", childNode) */
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  node.append(...children);
  return node;
}

/** Host picture change face: "wait", "good" or "warn". */
export function mood(name) {
  const host = document.querySelector(".host");
  const next = host.src.replace(/-\w+\.webp$/, `-${name}.webp`);
  if (host.src === next) return;
  host.src = next;
  host.classList.remove("turn");
  void host.offsetWidth; // restart animation
  host.classList.add("turn");
}

/** Dark code box with Copy button. */
export function codeBox(text, label) {
  const button = el("button", { type: "button" }, "Copy");
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = "Copied";
    } catch {
      button.textContent = "Select and copy by hand";
    }
    setTimeout(() => { button.textContent = "Copy"; }, 2000);
  });
  return el("div", { class: "code" }, el("pre", { tabindex: "0", role: "region", "aria-label": label }, el("code", {}, text)), button);
}

const WORDS = { stop: "Stop", look: "Look", fine: "Fine", info: "Note" };

/** One result row. level: stop, look, fine or info. */
export function finding(level, title, ...body) {
  return el("li", {}, el("span", { class: `mark ${level}` }, WORDS[level]), el("div", {}, el("h3", {}, title), ...body));
}
