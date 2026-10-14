import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const execFileAsync = promisify(execFile);
const workflowScripts = [
  "typecheck",
  "test:product-boundary",
  "test:recognition-evaluation",
  "test:guided-workflow",
  "test:video-reference",
  "test:video-playback",
  "test:project-lifecycle",
];
const iosScripts = [
  "test:native-evaluation-config",
  "test:ios-native-check",
  "check:ios-native",
  "test:metro-hermes",
];

function npmCommand(script) {
  const npmCli = process.env.npm_execpath;
  if (npmCli) {
    return { id: script, file: process.execPath, args: [npmCli, "run", script], label: `npm run ${script}` };
  }
  // A .cmd file is not a Windows executable; only fixed, internal script names reach this shell.
  return process.platform === "win32"
    ? { id: script, file: process.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", `npm.cmd run ${script}`], label: `npm.cmd run ${script}` }
    : { id: script, file: "npm", args: ["run", script], label: `npm run ${script}` };
}

function commandsFor(mode, rootDir) {
  const commands = workflowScripts.map(npmCommand);
  if (mode === "ios-input") {
    commands.push(...iosScripts.map(npmCommand));
    const expo = join(rootDir, "node_modules", "expo", "bin", "cli");
    commands.push(
      { id: "expo-public-config", file: process.execPath, args: [expo, "config", "--type", "public"], label: "expo config --type public" },
      { id: "expo-web-export", file: process.execPath, args: [expo, "export", "--platform", "web", "--output-dir", ".tmp-tests/verification/web-export"], label: "expo export --platform web --output-dir .tmp-tests/verification/web-export" },
    );
  }
  return commands;
}

async function sourceSnapshot(rootDir) {
  const git = async (...args) => (await execFileAsync("git", args, { cwd: rootDir, maxBuffer: 64 * 1024 * 1024, windowsHide: true })).stdout;
  const head = (await git("rev-parse", "HEAD")).trim();
  const status = await git("status", "--porcelain=v1");
  const diff = await git("diff", "HEAD", "--binary", "--no-ext-diff");
  const untrackedSourceFiles = (await git("ls-files", "--others", "--exclude-standard", "-z", "--", "app", "src", "modules", "scripts", "tests", "docs", "AGENTS.md", "README.md", "package.json", "package-lock.json", "app.json", "eas.json", "tsconfig.json", "babel.config.js", "metro.config.js"))
    .split("\0").filter(Boolean).sort();
  const untrackedHash = createHash("sha256");
  for (const path of untrackedSourceFiles) {
    const content = await readFile(join(rootDir, path));
    untrackedHash.update(path).update("\0").update(createHash("sha256").update(content).digest()).update("\0");
  }
  return {
    head,
    dirty: status.length > 0,
    status,
    trackedDiffSha256: createHash("sha256").update(diff).digest("hex"),
    untrackedSourceFiles,
    untrackedSourceSha256: untrackedHash.digest("hex"),
  };
}

async function execute(command, rootDir, logPath) {
  const startedAt = new Date().toISOString();
  const log = createWriteStream(logPath);
  await once(log, "open");
  const display = command.label || JSON.stringify([command.file, ...command.args]);
  log.write(`${startedAt}\n${display}\n\n`);
  console.log(`\n[verify] ${display}`);
  const result = await new Promise((resolveResult) => {
    let error;
    const child = spawn(command.file, command.args, { cwd: rootDir, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (chunk) => { log.write(chunk); process.stdout.write(chunk); });
    child.stderr.on("data", (chunk) => { log.write(chunk); process.stderr.write(chunk); });
    child.on("error", (reason) => { error = reason.message; });
    child.on("close", (exitCode, signal) => resolveResult({ exitCode: error ? 1 : exitCode ?? 1, signal, ...(error ? { error } : {}) }));
  });
  const finishedAt = new Date().toISOString();
  log.end(`\n${finishedAt}\nexitCode=${result.exitCode} signal=${result.signal || "none"}${result.error ? `\n${result.error}` : ""}\n`);
  await once(log, "finish");
  return { ...result, startedAt, finishedAt, durationMs: Date.parse(finishedAt) - Date.parse(startedAt), logPath };
}

export async function runVerification({
  mode = "workflow",
  rootDir = ROOT,
  outputRoot = join(rootDir, ".tmp-tests", "verification"),
  commands = commandsFor(mode, rootDir),
  captureSource = () => sourceSnapshot(rootDir),
} = {}) {
  if (!["workflow", "ios-input"].includes(mode)) throw new Error(`Unknown verification mode: ${mode}`);
  const startedAt = new Date().toISOString();
  const runId = `${startedAt.replace(/[:.]/g, "-")}-${mode}-${randomUUID().slice(0, 8)}`;
  const runDirectory = join(outputRoot, runId);
  await mkdir(runDirectory, { recursive: true });
  const report = {
    schemaVersion: 1,
    runId,
    mode,
    startedAt,
    rootDir,
    reportPath: join(runDirectory, "report.json"),
    status: "running",
    exitCode: 0,
    sourceBefore: null,
    sourceAfter: null,
    sourceChanged: null,
    manualChecks: { browser: "not-run", physicalIPhone: "not-run" },
    steps: commands.map((command) => ({ id: command.id, command: [command.file, ...command.args], label: command.label || command.id, status: "skipped", exitCode: null })),
  };
  const save = async () => writeFile(report.reportPath, `${JSON.stringify(report, null, 2)}\n`);
  await save();
  try {
    report.sourceBefore = await captureSource();
    for (const [index, command] of commands.entries()) {
      const logPath = join(runDirectory, `${String(index + 1).padStart(2, "0")}-${command.id.replace(/[^a-zA-Z0-9_-]/g, "-")}.log`);
      Object.assign(report.steps[index], { status: "running", logPath });
      await save();
      const result = await execute(command, rootDir, logPath);
      Object.assign(report.steps[index], result, { status: result.exitCode === 0 ? "passed" : "failed" });
      await save();
      if (result.exitCode !== 0) { report.exitCode = result.exitCode; break; }
    }
    report.sourceAfter = await captureSource();
    report.sourceChanged = JSON.stringify(report.sourceBefore) !== JSON.stringify(report.sourceAfter);
    if (report.sourceChanged) {
      report.error = "Source changed during verification; rerun against a stable working tree.";
      report.exitCode ||= 1;
    }
  } catch (error) {
    report.error = error.stack || String(error);
    report.exitCode ||= 1;
    const activeStep = report.steps.find((step) => step.status === "running");
    if (activeStep) Object.assign(activeStep, { status: "failed", exitCode: 1, error: report.error });
  }
  report.finishedAt = new Date().toISOString();
  report.durationMs = Date.parse(report.finishedAt) - Date.parse(startedAt);
  report.status = report.exitCode === 0 ? "passed" : "failed";
  await save();
  await writeFile(join(outputRoot, `latest-${mode}.json`), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`\n[verify] ${report.status}; report: ${report.reportPath}`);
  if (report.error) console.error(`[verify] ${report.error}`);
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = (await runVerification({ mode: process.argv[2] || "workflow" })).exitCode;
  } catch (error) {
    console.error(error.stack || String(error));
    process.exitCode = 1;
  }
}
