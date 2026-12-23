import assert from "node:assert/strict";
import { mkdtemp, readFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { commandsFor, runVerification } from "../scripts/verify-workflow.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const source = {
  head: "a".repeat(40),
  dirty: true,
  status: " M package.json\n",
  trackedDiffSha256: "b".repeat(64),
  untrackedSourceSha256: "c".repeat(64),
};
const captureSource = async () => source;

async function outputRoot() {
  const parent = join(ROOT, ".tmp-tests", "verification", "runner-tests");
  await mkdir(parent, { recursive: true });
  return mkdtemp(join(parent, "case-"));
}

function nodeCommand(id, source) {
  return { id, file: process.execPath, args: ["-e", source] };
}

test("waits for each real process, preserves output, and leaves manual gates unverified", async () => {
  const output = await outputRoot();
  const marker = join(output, "first-finished.txt");
  const commands = [
    nodeCommand("first", `setTimeout(() => { require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ready'); console.log('first stdout'); console.error('first stderr'); }, 40);`),
    nodeCommand("second", `if (require('node:fs').readFileSync(${JSON.stringify(marker)}, 'utf8') !== 'ready') process.exit(9); console.log('second stdout');`),
  ];
  const report = await runVerification({ commands, outputRoot: output, captureSource });

  assert.equal(report.status, "passed");
  assert.equal(report.exitCode, 0);
  assert.deepEqual(report.steps.map((step) => step.id), ["first", "second"]);
  assert.ok(Date.parse(report.steps[1].startedAt) >= Date.parse(report.steps[0].finishedAt));
  assert.equal(report.steps[0].exitCode, 0);
  assert.match(await readFile(report.steps[0].logPath, "utf8"), /first stdout/);
  assert.match(await readFile(report.steps[0].logPath, "utf8"), /first stderr/);
  assert.deepEqual(report.manualChecks, { browser: "not-run", physicalIPhone: "not-run" });
  assert.match(report.sourceBefore.head, /^[a-f0-9]{40}$/);
  assert.equal(typeof report.sourceBefore.dirty, "boolean");
  assert.match(report.sourceBefore.trackedDiffSha256, /^[a-f0-9]{64}$/);
  assert.equal(report.sourceChanged, false);
  const saved = JSON.parse(await readFile(report.reportPath, "utf8"));
  assert.equal(saved.status, "passed");
  assert.equal(saved.steps[1].command[0], process.execPath);
  assert.equal(JSON.parse(await readFile(join(output, "latest-workflow.json"), "utf8")).reportPath, report.reportPath);
});

test("returns the failing exit code and records later commands as skipped", async () => {
  const report = await runVerification({
    outputRoot: await outputRoot(),
    captureSource,
    commands: [
      nodeCommand("failed", "console.error('decisive failure'); process.exit(7);"),
      nodeCommand("must-not-run", "console.log('unexpected execution');"),
    ],
  });

  assert.equal(report.status, "failed");
  assert.equal(report.exitCode, 7);
  assert.equal(report.steps[0].exitCode, 7);
  assert.equal(report.steps[1].status, "skipped");
  assert.equal(report.steps[1].exitCode, null);
  assert.match(await readFile(report.steps[0].logPath, "utf8"), /decisive failure/);
  assert.equal(JSON.parse(await readFile(report.reportPath, "utf8")).exitCode, 7);
});

test("a process that cannot start still produces a failed report and diagnostic log", async () => {
  const output = await outputRoot();
  const report = await runVerification({
    outputRoot: output,
    captureSource,
    commands: [{ id: "missing-program", file: join(output, "missing-program.exe"), args: [] }],
  });

  assert.equal(report.status, "failed");
  assert.equal(report.exitCode, 1);
  assert.match(report.steps[0].error, /ENOENT/);
  assert.match(await readFile(report.steps[0].logPath, "utf8"), /ENOENT/);
  assert.equal(JSON.parse(await readFile(report.reportPath, "utf8")).steps[0].status, "failed");
});

test("successful commands cannot pass a run whose source changed during verification", async () => {
  let snapshots = 0;
  const report = await runVerification({
    outputRoot: await outputRoot(),
    commands: [nodeCommand("success", "process.exit(0);")],
    captureSource: async () => snapshots++ === 0 ? source : { ...source, trackedDiffSha256: "d".repeat(64) },
  });

  assert.equal(report.steps[0].status, "passed");
  assert.equal(report.sourceChanged, true);
  assert.equal(report.status, "failed");
  assert.equal(report.exitCode, 1);
  assert.match(report.error, /source changed/i);
});

test("workflow runs the whole test suite; ios-input adds only the build-input checks", async () => {
  const ids = (mode) => commandsFor(mode).map((command) => command.id);
  assert.deepEqual(ids("workflow"), ["typecheck", "test"]);
  assert.deepEqual(ids("ios-input"), ["typecheck", "test", "check:ios-native", "expo-public-config", "expo-web-export"]);
  const { scripts } = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8"));
  for (const id of ids("ios-input").filter((name) => !name.startsWith("expo-"))) assert.ok(scripts[id], `package.json has no script ${id}`);
  // 手写的测试子集会漏掉新文件，别再加回来。
  assert.deepEqual(Object.keys(scripts).filter((name) => name.startsWith("test:")), []);
});

test("CI shards exactly the files that npm test runs", async () => {
  const nodeTestGlobs = (text) => {
    const line = text.split(/\n|&&/).find((part) => part.includes("node --test "));
    return line.match(/"[^"]+"/g);
  };
  const { scripts } = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8"));
  const ci = await readFile(join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
  assert.deepEqual(nodeTestGlobs(scripts.test), ['".tmp-tests/build/tests/*.test.js"', '"tests/*.test.mjs"']);
  assert.deepEqual(nodeTestGlobs(ci.replace(/^\s*#.*$/gm, "")), nodeTestGlobs(scripts.test));
});
