/**
 * 编译 tools/pose-eval/app_replay.ts 与 check_compat.ts（直接引用仓库内 App 的 TypeScript 代码，不复制不改写）。
 * 用法：node tools/pose-eval/build.mjs
 */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "../..");
const tsconfigPath = path.join(__dirname, "tsconfig.json");
const tscJs = path.join(repoRoot, "node_modules", "typescript", "bin", "tsc");

if (!fs.existsSync(tscJs)) {
  console.error(`找不到本地 TypeScript 编译器：${tscJs}`);
  process.exit(1);
}

execFileSync(process.execPath, [tscJs, "-p", tsconfigPath], {
  cwd: repoRoot,
  stdio: "inherit",
});

const builtReplay = path.join(__dirname, ".build", "tools", "pose-eval", "app_replay.js");
const builtCompat = path.join(__dirname, ".build", "tools", "pose-eval", "check_compat.js");
console.log(`[pose-eval] 编译完成：\n  - ${builtReplay}\n  - ${builtCompat}`);
