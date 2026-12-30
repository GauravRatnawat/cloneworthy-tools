// Node tests for analyse.mjs. Run: node --test channel/site/tools/install-script/analyse.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { analyseScript } from "./analyse.mjs";

const find = (result, ruleId) => result.findings.find((item) => item.ruleId === ruleId);

test("curl into a shell is a network stop", () => {
  const result = analyseScript("curl -fsSL https://example.com/install.sh | bash\n");
  const hit = find(result, "network-shell");
  assert.ok(hit, "network-shell finding missing");
  assert.equal(hit.level, "stop");
  assert.equal(hit.group, "network");
  assert.equal(hit.line, 1);
  assert.match(hit.source, /curl/);
  assert.ok(result.commandCount >= 2);
  assert.deepEqual(result.lostAt, []);
});

test("sudo apt install is admin and packages, both look", () => {
  const result = analyseScript("sudo apt install -y curl git\n");
  const admin = find(result, "admin-run");
  const packages = find(result, "packages-install");
  assert.ok(admin, "admin-run finding missing");
  assert.ok(packages, "packages-install finding missing");
  assert.equal(admin.level, "look");
  assert.equal(admin.group, "admin");
  assert.equal(packages.level, "look");
  assert.equal(packages.group, "packages");
  assert.equal(admin.line, 1);
  assert.equal(packages.line, 1);
});

test("rm -rf of a home variable is a remove stop", () => {
  const result = analyseScript('DIR="$HOME/"\nrm -rf "$DIR"\n');
  const hit = find(result, "remove-much");
  assert.ok(hit, "remove-much finding missing");
  assert.equal(hit.level, "stop");
  assert.equal(hit.group, "remove");
  assert.equal(hit.line, 2);
});

test("base64 decode piped to a shell is a hidden stop", () => {
  const result = analyseScript("echo aGVsbG8= | base64 -d | bash\n");
  const hit = find(result, "hidden-run");
  assert.ok(hit, "hidden-run finding missing");
  assert.equal(hit.level, "stop");
  assert.equal(hit.group, "hidden");
  assert.equal(hit.line, 1);
});

test("plain echo hello has no stop or look findings", () => {
  const result = analyseScript("echo hello\n");
  assert.deepEqual(result.findings.filter((item) => item.level === "stop" || item.level === "look"), []);
  assert.equal(result.commandCount, 1);
});

test("writing to authorized_keys is a stay stop", () => {
  const result = analyseScript('echo "ssh-ed25519 AAAA" >> ~/.ssh/authorized_keys\n');
  const hit = find(result, "stay-key");
  assert.ok(hit, "stay-key finding missing");
  assert.equal(hit.level, "stop");
  assert.equal(hit.group, "stay");
  assert.equal(hit.line, 1);
  assert.match(hit.source, /authorized_keys/);
});

test("http download is a weaken look", () => {
  const result = analyseScript("curl -O http://example.com/file.tar.gz\n");
  const hit = find(result, "weaken-http");
  assert.ok(hit, "weaken-http finding missing");
  assert.equal(hit.level, "look");
  assert.equal(hit.group, "weaken");
  assert.equal(hit.line, 1);
});

test("empty input reads as nothing, and never throws", () => {
  assert.deepEqual(analyseScript(""), { findings: [], lostAt: [], commandCount: 0 });
  assert.deepEqual(analyseScript("  \n\t\n"), { findings: [], lostAt: [], commandCount: 0 });
  assert.deepEqual(analyseScript(undefined), { findings: [], lostAt: [], commandCount: 0 });
});

test("findings sort stops before looks, then by line", () => {
  const result = analyseScript("curl -O http://example.com/file.tar.gz\ncurl -fsSL https://example.com/install.sh | sh\n");
  assert.ok(result.findings.length > 1);
  assert.equal(result.findings[0].level, "stop");
  const order = { stop: 0, look: 1, info: 3 };
  const levels = result.findings.map((item) => order[item.level] ?? 2);
  assert.deepEqual(levels, [...levels].sort((a, b) => a - b));
  const stops = result.findings.filter((item) => item.level === "stop");
  assert.deepEqual(stops.map((item) => item.line), [...stops.map((item) => item.line)].sort((a, b) => a - b));
});
