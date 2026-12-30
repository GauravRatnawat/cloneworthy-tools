// Tests for the pure sandbox builder. Run with: node --test logic.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSandbox } from "./logic.mjs";

const FORBIDDEN = ["--privileged", "docker.sock", "--network host"];

function assertSafe(plan) {
  const all = JSON.stringify(plan);
  for (const bad of FORBIDDEN) assert.ok(!all.includes(bad), `output must not contain ${bad}`);
  assert.equal(plan.errors.length, 0);
}

test("default clone plan has network none and the safe flags", () => {
  const plan = buildSandbox({ repo: "facebook/react", stack: "other", mode: "clone" });
  assertSafe(plan);
  assert.match(plan.run, /--network none/);
  assert.match(plan.run, /--memory 1g/);
  assert.match(plan.run, /--cpus 2/);
  assert.match(plan.run, /--rm/);
  assert.match(plan.run, /--cap-drop ALL/);
  assert.match(plan.run, /--security-opt no-new-privileges/);
  assert.match(plan.run, /--read-only --tmpfs \/tmp/);
  assert.equal(plan.stack, "generic");
  assert.match(plan.dockerfile, /^FROM alpine:3\.20$/m);
  assert.match(plan.build, /git clone https:\/\/github\.com\/facebook\/react\.git react/);
  assert.match(plan.build, /docker build -t sandbox-react \.$/m);
  assert.ok(plan.notes.length >= 5);
  for (const note of plan.notes) {
    assert.ok(["stop", "look", "fine", "info"].includes(note.level));
    assert.ok(note.title && note.body);
  }
});

test("each stack gives the right base image in clone mode", () => {
  const cases = [
    ["node", "node:20-alpine"],
    ["python", "python:3.12-slim"],
    ["go", "golang:1.22-alpine"],
    ["rust", "rust:1-slim"],
    ["generic", "alpine:3.20"],
    ["other", "alpine:3.20"],
  ];
  for (const [stack, image] of cases) {
    const plan = buildSandbox({ repo: "owner/repo", stack, mode: "clone" });
    assertSafe(plan);
    assert.ok(plan.dockerfile.startsWith(`FROM ${image}\n`), `${stack} should start FROM ${image}`);
  }
});

test("each stack gives the right base image in folder mode", () => {
  const cases = [
    ["node", "node:20-alpine"],
    ["python", "python:3.12-slim"],
    ["go", "golang:1.22-alpine"],
    ["rust", "rust:1-slim"],
    ["other", "alpine:3.20"],
  ];
  for (const [stack, image] of cases) {
    const plan = buildSandbox({ repo: "my-repo", stack, mode: "folder" });
    assertSafe(plan);
    assert.ok(plan.run.includes(` ${image} sh`), `${stack} folder run should use ${image}`);
    assert.equal(plan.dockerfile, "");
    assert.equal(plan.build, "");
  }
});

test("folder mode mounts the folder read only at /work", () => {
  const plan = buildSandbox({ repo: "my-app", mode: "folder", stack: "python" });
  assertSafe(plan);
  assert.ok(plan.run.includes('-v "$PWD/my-app:/work:ro"'));
  assert.ok(plan.run.includes("-w /work"));
  assert.ok(plan.warnings.some((text) => text.includes("read every file")));
  const noReadOnly = buildSandbox({ repo: "my-app", mode: "folder", stack: "python", readOnly: false });
  assertSafe(noReadOnly);
  assert.ok(!noReadOnly.run.includes("--read-only"));
  assert.ok(noReadOnly.run.includes(":/work:ro"));
});

test("folder mode with no repo uses my-repo", () => {
  const plan = buildSandbox({ mode: "folder" });
  assertSafe(plan);
  assert.ok(plan.run.includes('"$PWD/my-repo:/work:ro"'));
});

test("image mode runs the typed image with no mount and no shell tail", () => {
  const plan = buildSandbox({ repo: "nginx:1.27", mode: "image" });
  assertSafe(plan);
  assert.ok(plan.run.endsWith(" nginx:1.27"));
  assert.ok(!plan.run.includes("-v "));
  assert.equal(plan.dockerfile, "");
  assert.equal(plan.build, "");
  const viaImage = buildSandbox({ image: "owner/image:tag", mode: "image" });
  assertSafe(viaImage);
  assert.ok(viaImage.run.endsWith(" owner/image:tag"));
  const latest = buildSandbox({ repo: "nginx", mode: "image" });
  assert.ok(latest.warnings.some((text) => text.includes("latest")));
});

test("invalid env names are dropped with a warning, valid ones add the env file", () => {
  const plan = buildSandbox({ repo: "owner/repo", envNames: "API_KEY, bad-name, 9LIVES, BASE_URL" });
  assertSafe(plan);
  assert.ok(plan.run.includes("--env-file .env.sandbox"));
  assert.ok(plan.warnings.some((text) => text.includes("bad-name") && text.includes("9LIVES")));
  assert.ok(plan.notes.some((note) => note.body.includes("API_KEY, BASE_URL")));
  const onlyBad = buildSandbox({ repo: "owner/repo", envNames: "bad-name" });
  assertSafe(onlyBad);
  assert.ok(!onlyBad.run.includes("--env-file"));
  assert.ok(onlyBad.warnings.some((text) => text.includes("bad-name")));
  const asArray = buildSandbox({ repo: "owner/repo", envNames: ["API_KEY", "BAD-NAME"] });
  assertSafe(asArray);
  assert.ok(asArray.run.includes("--env-file .env.sandbox"));
});

test("invalid ports give errors and no commands", () => {
  for (const ports of ["80:3000", "70000", "abc:3000", "8080:80", "8080:99999", "-1"]) {
    const plan = buildSandbox({ repo: "owner/repo", ports });
    assert.ok(plan.errors.length >= 1, `ports ${ports} should fail`);
    assert.equal(plan.run, "");
    assert.equal(plan.build, "");
    assert.equal(plan.dockerfile, "");
  }
});

test("valid ports are published host to container", () => {
  const plan = buildSandbox({ repo: "owner/repo", ports: "8080:3000, 9000", network: "on" });
  assertSafe(plan);
  assert.ok(plan.run.includes("-p 8080:3000"));
  assert.ok(plan.run.includes("-p 9000:9000"));
  const off = buildSandbox({ repo: "owner/repo", ports: "8080:3000" });
  assert.ok(off.run.includes("-p 8080:3000"));
  assert.ok(off.warnings.some((text) => text.includes("network is none")));
});

test("repo-check style inputs parse for every stack pickStack sends", () => {
  // pickStack in repo-check returns node, python, rust, go or other, with repo as owner/repo.
  for (const stack of ["node", "python", "rust", "go", "other"]) {
    const plan = buildSandbox({ repo: "pallets/flask", stack, mode: "clone" });
    assertSafe(plan);
    assert.match(plan.run, /--network none/);
    assert.equal(plan.folder, "flask");
  }
  const fromUrl = buildSandbox({ repo: "https://github.com/pallets/flask", stack: "python", mode: "clone" });
  assertSafe(fromUrl);
  assert.equal(fromUrl.folder, "flask");
  assert.match(fromUrl.build, /git clone https:\/\/github\.com\/pallets\/flask\.git flask/);
});

test("network on and gpu add flags only when asked, with warnings", () => {
  const off = buildSandbox({ repo: "owner/repo" });
  assertSafe(off);
  assert.ok(!off.run.includes("--gpus"));
  const plan = buildSandbox({ repo: "owner/repo", network: "on", gpu: true });
  assertSafe(plan);
  assert.ok(plan.run.includes("--network bridge"));
  assert.ok(!plan.run.includes("--network none"));
  assert.ok(plan.run.includes("--gpus all"));
  assert.ok(plan.warnings.some((text) => text.includes("Network is on")));
  assert.ok(plan.warnings.some((text) => text.includes("GPU access is on")));
});

test("memory and cpu choices land in the run line, bad ones fail", () => {
  const plan = buildSandbox({ repo: "owner/repo", memory: "4g", cpu: 0.5 });
  assertSafe(plan);
  assert.ok(plan.run.includes("--memory 4g"));
  assert.ok(plan.run.includes("--cpus 0.5"));
  for (const input of [{ memory: "9g" }, { memory: "1024m" }, { cpu: "two" }, { cpu: 0 }, { cpu: -1 }]) {
    const bad = buildSandbox({ repo: "owner/repo", ...input });
    assert.ok(bad.errors.length >= 1, JSON.stringify(input));
    assert.equal(bad.run, "");
  }
});

test("repo folder name is sanitised and unsafe input is rejected", () => {
  const plan = buildSandbox({ repo: "Owner/My.App", stack: "node" });
  assertSafe(plan);
  assert.equal(plan.folder, "my-app");
  assert.match(plan.build, /cd my-app/);
  assert.match(plan.run, /sandbox-my-app/);
  for (const bad of [
    { repo: "flask", mode: "clone" },
    { repo: "", mode: "clone" },
    { repo: "a/b/c", mode: "clone" },
    { repo: "facebook/react; rm -rf ~", mode: "clone" },
    { repo: "../evil", mode: "folder" },
    { repo: "NGINX", mode: "image" },
    { repo: "../evil", mode: "image" },
    { repo: "img; rm -rf ~", mode: "image" },
  ]) {
    const rejected = buildSandbox(bad);
    assert.ok(rejected.errors.length >= 1, JSON.stringify(bad));
    assert.equal(rejected.run, "");
    assertSafe(rejected.errors.length ? { ...rejected, errors: [] } : rejected);
  }
});

test("no plan ever contains unsafe docker strings", () => {
  const plans = [
    buildSandbox({ repo: "owner/repo" }),
    buildSandbox({ repo: "owner/repo", network: "on", gpu: true, ports: "8080:3000", envNames: "API_KEY" }),
    buildSandbox({ repo: "my-repo", mode: "folder", stack: "rust", readOnly: false }),
    buildSandbox({ repo: "owner/image:tag", mode: "image", network: "on" }),
    buildSandbox({ repo: "owner/repo", stack: "mystery" }),
  ];
  for (const plan of plans) {
    assertSafe(plan);
    assert.ok(!plan.run.includes("--privileged"));
    assert.ok(!plan.run.includes("docker.sock"));
    assert.ok(!plan.run.includes("--network host"));
  }
  const mystery = plans.at(-1);
  assert.equal(mystery.stack, "generic");
  assert.ok(mystery.warnings.some((text) => text.includes("not known")));
});
