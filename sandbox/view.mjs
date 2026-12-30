// Turn a sandbox plan into page parts.
import { codeBox, el, finding } from "../tools.mjs";

/** Fill target and give back the heading that should get focus. */
export function showResults(target, plan) {
  const heading = el("h2", { tabindex: "-1" }, "Your commands");
  target.replaceChildren(commands(plan, heading), why(plan), limits(plan));
  return heading;
}

function commands(plan, heading) {
  const parts = [];
  if (plan.dockerfile) {
    parts.push(
      el("h3", {}, "Dockerfile"),
      el("p", {}, "Save this as a file named Dockerfile in the cloned folder, before the build lines run."),
      codeBox(plan.dockerfile, "Dockerfile. Save this as a file named Dockerfile in the cloned folder."),
    );
  }
  if (plan.build) {
    parts.push(el("h3", {}, "Build it"), codeBox(plan.build, "Build commands. Clone the repo, then build the image."));
  }
  if (plan.run) {
    parts.push(el("h3", {}, "Run it"), codeBox(plan.run, "Run command"));
  }
  if (!parts.length) parts.push(el("p", {}, "No commands to show."));
  const lead = plan.dockerfile
    ? "Copy each block in order. Read the safety notes below before you run anything you do not trust."
    : "Copy the run line into a terminal. Read the safety notes below before you run anything you do not trust.";
  return el("section", {}, heading, el("p", { class: "lead" }, lead), ...parts);
}

function why(plan) {
  const rows = (plan.notes ?? []).map((note) => finding(note.level, note.title, el("p", {}, note.body)));
  return el(
    "section",
    {},
    el("h2", {}, "Why each line is there"),
    el("p", { class: "lead" }, "Plain words for each safety line in the commands above. If a line is not listed here, it is just the image name or the shell you asked for."),
    el("ul", { class: "finds" }, ...rows),
  );
}

function limits(plan) {
  const items = [
    ...(plan.warnings ?? []),
    "This plan lowers risk. It does not make untrusted code safe against Docker escapes or bugs in Docker itself. Keep Docker updated, and only run code from sources you have some reason to trust.",
    "If the run line uses the env file, that file holds real keys. Keep it out of git, do not paste its values in chat or public issues, and use throwaway keys with tight limits and short lives.",
    "With network on, the box can reach the internet. How much of your local network it can reach depends on your Docker setup, so turn network off when the app does not need it.",
  ];
  return el(
    "section",
    {},
    el("h2", {}, "Before you run it"),
    el("div", { class: "limits" }, el("ul", {}, ...items.map((text) => el("li", {}, text)))),
  );
}
