// 架构守门：文件级 import 环、目录分层、npm 依赖边界、路由清单、没人用的导出。解析在 tests/support/importGraph.mjs。
// 规则写在下面的 LAYERS；已有的违例逐条列在 KNOWN_VIOLATIONS 和 knownUnusedExports.json 里：
// 新增一条会失败，修掉一条却没从名单里删也会失败，所以名单只会变短。
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { checkLayers, findCycles, findUnusedExports, parseModules, readSources } from "./support/importGraph.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// 太长，单独放一个文件；其中 runtimeIntegrity.ts 按约定先不动。
const KNOWN_UNUSED_FILE = path.join(ROOT, "tests", "fixtures", "knownUnusedExports.json");

const DATA = ["src/types", "src/constants", "src/utils", "src/i18n"];
const LOGIC = [...DATA, "src/cv/identity", "src/cv", "src/native", "src/workflow", "src/services", "src/state"];

/**
 * 分层表，从底到顶。uses：可以依赖的层（写到单个文件的只许依赖那个文件）；usesTypesOf：只许 import type；
 * packages: false：不许值依赖任何 npm 包（import type 可以）。同一层内部随便用，但不许成环。
 */
const LAYERS = {
  // 数据形状和随形状走的常量，谁都能用，所以自己什么都不依赖。
  "src/types": { uses: [], packages: false },
  // 颜色、字号等视觉常量。
  "src/constants": { uses: [] },
  // 没有业务状态的小工具；提示文字要翻译，所以能用 i18n。
  "src/utils": { uses: ["src/types", "src/constants", "src/i18n"] },
  // 翻译和显示名。
  "src/i18n": { uses: ["src/types", "src/utils"] },
  // 冻结的身份内核，数值要和 Python 逐位一致，只碰骨架几何和基础层。
  "src/cv/identity": { uses: ["src/types", "src/utils", "src/cv/bodyPoints.ts"], packages: false },
  // 纯算法：不认识 React、Expo、语言、原生模块和项目状态，Node 里就能重放。
  "src/cv": { uses: ["src/types", "src/utils", "src/cv/identity"], packages: false },
  // 原生模块的 JS 边界；归一化检测结果时要用算法约定的常量（人数上限、直方图尺寸）。
  "src/native": { uses: ["src/types", "src/utils", "src/cv/stableDancerSlots.ts", "src/cv/identity/index.ts"] },
  // 引导流程处于哪一步，纯函数。
  "src/workflow": { uses: ["src/types"] },
  // 存取和格式转换：项目文件、视频文件、检测缓存；不知道谁在用它。
  "src/services": { uses: ["src/types", "src/utils", "src/i18n", "src/cv", "src/cv/identity"], usesTypesOf: ["src/native"] },
  // 全局状态和自动保存，调用 services 落盘。
  "src/state": { uses: ["src/types", "src/utils", "src/cv", "src/cv/identity", "src/services"] },
  // 把状态、算法、原生和存取接起来；不画界面。
  "src/hooks": { uses: LOGIC },
  // 可复用的界面块，不知道自己在哪一页。
  "src/components": { uses: [...LOGIC, "src/hooks"] },
  // 整页。
  "src/screens": { uses: [...LOGIC, "src/hooks", "src/components"] },
  // expo-router 路由，只有它知道路径。
  app: { uses: [...LOGIC, "src/hooks", "src/components", "src/screens"] },
  // 本地 Expo 模块，独立成包，不认识 App 源码。
  "modules/choreo-pose/src": { uses: [] },
};

/** 现有违例。修好一条就删掉对应的一行；不要往里加。 */
const KNOWN_VIOLATIONS = {
  cycles: [
    "src/cv/identity/atoms.ts <-> src/cv/identity/featurePath.ts <-> src/cv/identity/pipeline.ts",
    "src/cv/identity/prepare.ts <-> src/cv/identity/tracker.ts",
    "src/types/index.ts <-> src/types/nativePose.ts <-> src/types/project.ts",
  ],
  layers: [
    "src/cv/anchorChoice.ts -> src/i18n/tx.ts",
    "src/cv/formationTimeline.ts -> src/i18n/displayNames.ts",
    "src/cv/formationTimeline.ts -> src/i18n/tx.ts",
    "src/cv/identityAnalysis.ts -> src/native/videoDetection.ts",
    "src/cv/identityFrames.ts -> src/native/videoDetection.ts",
    "src/cv/mirrorExclusion.ts -> src/native/videoDetection.ts",
    "src/cv/precheckVerdict.ts -> src/i18n/tx.ts",
    "src/i18n/displayNames.ts -> src/cv/formationTemplates.ts",
    "src/services/projectRestore.ts -> src/state/ChoreographyContext.tsx",
    "src/services/projectRestore.ts -> src/state/projectDraft.ts",
    "src/services/projectRestore.ts -> src/state/projectIdentity.ts",
    "src/services/projectStorage.ts -> src/state/ChoreographyContext.tsx",
    "src/services/projectStorage.ts -> src/state/activeDraftMedia.ts",
    "src/services/projectVideoStorage.ts -> src/state/activeDraftMedia.ts",
    "src/utils/transitionText.ts -> src/cv/transitionSummary.ts",
  ],
};

const aliases = { "choreo-pose": "modules/choreo-pose/src/index.ts" };
const appModules = parseModules(readSources(ROOT, ["src", "app", "modules/choreo-pose/src"]), { aliases });

/** 实际违例和名单必须一条不差；两种不一致分开报，好知道该改代码还是该删名单。 */
function assertExactly(actual, known, label) {
  const added = actual.filter((item) => !known.includes(item));
  const fixed = known.filter((item) => !actual.includes(item));
  const report = [
    ...(added.length > 0 ? ["新增的违例，请改代码：", ...added] : []),
    ...(fixed.length > 0 ? ["已经修掉的，请从名单里删掉：", ...fixed] : []),
  ];
  assert.ok(report.length === 0, `${label}\n${report.join("\n")}`);
}

test("no file-level import cycle, value or type", () => {
  assertExactly(findCycles(appModules), KNOWN_VIOLATIONS.cycles, "import 环");
});

test("every import follows the layer table", () => {
  const { violations, unlayered, unusedFilePermits } = checkLayers(appModules, LAYERS);
  assert.deepEqual(unlayered, [], "新目录要先在 LAYERS 里写明属于哪一层");
  assertExactly(violations, KNOWN_VIOLATIONS.layers, "越层依赖");
  assert.deepEqual(unusedFilePermits, [], "LAYERS 里这些单文件许可已经没人用，请删掉");
});

test("every relative import resolves to a source file", () => {
  // 解析不到的边会让上面两条检查漏掉它；目前 src / app 也不从源码里 require 图片等资源。
  const unresolved = [...appModules].flatMap(([file, { imports }]) => imports.filter(({ asset }) => asset).map(({ asset }) => `${file} -> ${asset}`));
  assert.deepEqual(unresolved, []);
});

/** 产品边界：路由逐个列出，新加一页要先改这里；这些包各有替代，不许装回来。 */
const ROUTES = [
  "app/+native-intent.ts",
  "app/_layout.tsx",
  "app/editor.tsx",
  "app/formation-sync.tsx",
  "app/formation/[formationId].tsx",
  "app/index.tsx",
  "app/settings.tsx",
];
const BANNED_PACKAGES = {
  "expo-av": "视频播放只用 expo-video",
  "@mediapipe/tasks-vision": "识别只走原生 Core ML / Vision",
  "react-native-webview": "识别和播放都不经过网页",
  "choreo-video-focus": "已并入 choreo-pose 和 expo-video",
};
const VIDEO_ADAPTER = "src/components/video/VideoPlayer.tsx";

test("app holds exactly the known routes", () => {
  assert.deepEqual([...appModules.keys()].filter((file) => file.startsWith("app/")).sort(), ROUTES);
});

test("banned packages are neither installed nor imported, and only the player adapter uses expo-video", () => {
  const { dependencies, devDependencies } = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const { packages: locked } = JSON.parse(readFileSync(path.join(ROOT, "package-lock.json"), "utf8"));
  const importersOf = (name) => [...appModules].filter(([, { imports }]) => imports.some(({ pkg }) => pkg === name)).map(([file]) => file);
  const isLocked = (name) => Object.keys(locked).some((key) => key === `modules/${name}` || key.endsWith(`node_modules/${name}`));
  for (const [name, reason] of Object.entries(BANNED_PACKAGES)) {
    assert.ok(!(name in dependencies) && !(name in devDependencies) && !isLocked(name), `${name} 不许安装：${reason}`);
    assert.deepEqual(importersOf(name), [], `${name} 不许引用：${reason}`);
  }
  assert.deepEqual(importersOf("expo-video"), [VIDEO_ADAPTER], "播放器只有一个，都经过它");
});

test("every export of src is used by another file", (t) => {
  const everything = parseModules(
    readSources(ROOT, ["src", "app", "modules", "tests", "tools"], { pattern: /\.(tsx?|[mc]?js)$/, exclude: ["tools/research"] }),
    { aliases },
  );
  const { unused, testOnly } = findUnusedExports(everything, "src");
  const grouped = JSON.parse(readFileSync(KNOWN_UNUSED_FILE, "utf8"));
  const known = Object.entries(grouped).flatMap(([file, names]) => names.map((name) => `${file}#${name}`));
  // 只有测试在用的导出是信息，不算失败。
  t.diagnostic(`${testOnly.length} exports are used only by tests: ${testOnly.join(", ")}`);
  if (process.argv.includes("--prune")) {
    // 只删不加：合并几条分支后用 `node tests/architecture.test.mjs --prune` 去掉已经修好的条目。
    const left = Object.entries(grouped)
      .map(([file, names]) => [file, names.filter((name) => unused.includes(`${file}#${name}`))])
      .filter(([, names]) => names.length > 0);
    writeFileSync(KNOWN_UNUSED_FILE, `${JSON.stringify(Object.fromEntries(left), null, 2)}\n`);
    assertExactly(unused, known.filter((item) => unused.includes(item)), "没人用的导出");
    return;
  }
  assertExactly(unused, known, "没人用的导出（去掉 export 或删掉死代码；名单可用 node tests/architecture.test.mjs --prune 自动缩短）");
});

test("the architecture page names every layer and tool, and links and code paths in the documents exist", () => {
  const page = readFileSync(path.join(ROOT, "docs/architecture.md"), "utf8");
  const tools = readdirSync(path.join(ROOT, "tools"), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => `tools/${name}`);
  const layers = Object.keys(LAYERS).map((dir) => (dir.startsWith("modules/") ? path.posix.dirname(dir) : dir));
  assert.deepEqual([...layers, ...tools].filter((dir) => !page.includes(`\`${dir}/\``)), [], "docs/architecture.md 的目录表缺这些目录");

  // 验证记录是历史，里面的链接指向当时的本机目录，不查。
  const pages = ["README.md", "AGENTS.md", ...["docs", "docs/algorithms", "docs/adr"].flatMap((dir) => (
    readdirSync(path.join(ROOT, dir)).filter((name) => name.endsWith(".md")).map((name) => `${dir}/${name}`)))];
  const broken = pages.flatMap((file) => [...readFileSync(path.join(ROOT, file), "utf8").matchAll(/\]\((?!https?:|#)([^)#\s]+)(?:#[^)]*)?\)/g)]
    .filter(([, target]) => !existsSync(path.join(ROOT, path.dirname(file), target)))
    .map(([, target]) => `${file} -> ${target}`));
  assert.deepEqual(broken, []);

  // 反引号里写全的代码路径也要在；文件搬家时说明跟着改。video-identity-import.md 是原始设计，提到的旧文件不查。
  const missing = pages.filter((file) => file !== "docs/video-identity-import.md").flatMap((file) => (
    [...readFileSync(path.join(ROOT, file), "utf8").matchAll(/`((?:src|app|modules|plugins|scripts|tests|tools|docs|\.github)\/[^`\s*<>]+\.[a-z]+)`/g)]
      .filter(([, target]) => !existsSync(path.join(ROOT, target)))
      .map(([, target]) => `${file} -> ${target}`)));
  assert.deepEqual(missing, []);
});

// ── 检查器自检：内存里的小例子，确认违例真的会被抓到 ──

const parse = (files) => parseModules(new Map(Object.entries(files)));

test("self-test: value and type cycles are both detected", () => {
  assert.deepEqual(findCycles(parse({
    "src/a.ts": 'import { b } from "./b"; export const a = b;',
    "src/b.ts": 'import type { C } from "./c"; export const b = 1;',
    "src/c.ts": 'export type C = import("./a").A;',
    "src/d.ts": 'export * from "./e";',
    "src/e/index.ts": 'export const e = () => require("../d");',
    "src/f.ts": '// import "./g" 只在注释里\nimport { a } from "./a"; export const f = "import x from \\"./f\\"" + a;',
  })), ["src/a.ts <-> src/b.ts <-> src/c.ts", "src/d.ts <-> src/e/index.ts"]);
});

test("self-test: forbidden layers, packages and stale permits are detected", () => {
  const layers = {
    "src/types": { packages: false },
    "src/cv/identity": { uses: ["src/types", "src/cv/points.ts"], packages: false },
    "src/cv": { uses: ["src/cv/identity"], usesTypesOf: ["src/native"], packages: false },
    "src/native": { uses: ["src/cv/points.ts"] },
  };
  assert.deepEqual(checkLayers(parse({
    "src/types/a.ts": 'import type { ReactNode } from "react"; import { type View } from "react-native"; export type A = ReactNode | View;',
    "src/cv/points.ts": "export const p = 1;",
    "src/cv/identity/k.ts": 'import { p } from "../points"; import { big } from "../big"; export const k = p + big;',
    "src/cv/big.ts": 'import { memo } from "react"; import type { N } from "../native/n"; export const big = memo;',
    "src/cv/late.ts": 'import { n } from "../native/n"; export const late = () => import("@scope/pkg/sub");',
    "src/native/n.ts": 'import fs from "expo-file-system"; export const n = fs; export type N = 1;',
    "src/new/x.ts": "export const x = 1;",
  }), layers), {
    violations: [
      "src/cv/big.ts -> npm:react",
      "src/cv/identity/k.ts -> src/cv/big.ts",
      "src/cv/late.ts -> npm:@scope/pkg",
      "src/cv/late.ts -> src/native/n.ts",
    ],
    unlayered: ["src/new/x.ts"],
    unusedFilePermits: ["src/native -> src/cv/points.ts"],
  });
});

test("self-test: unused exports are told apart from re-exported, namespace and test-only ones", () => {
  assert.deepEqual(findUnusedExports(parse({
    "src/lib.ts": "export const used = 1, own = used; export type Shape = 1; export function viaStar() {} export const viaSpace = 1; export const onlyTest = 1; export default 1; // dead",
    "src/dead.ts": "const x = 1; export { x as renamed }; export const { first, second: [third] } = { first: 1, second: [2] };",
    "src/index.ts": 'export * from "./lib"; export { used as alias } from "./lib";',
    "src/user.ts": 'import { viaStar, alias } from "."; import * as lib from "./lib"; viaStar(alias, lib.viaSpace); let s: import("./lib").Shape; // own',
    "tests/a.test.mjs": 'const { onlyTest } = load("src/lib.ts"); load("src/lib.ts").default; const text = "third";',
  }), "src"), {
    unused: ["src/dead.ts#first", "src/dead.ts#renamed", "src/dead.ts#third", "src/lib.ts#default", "src/lib.ts#own"],
    testOnly: ["src/lib.ts#onlyTest"],
  });
});

test("self-test: a new violation and a stale entry both fail the comparison", () => {
  assert.doesNotThrow(() => assertExactly(["a"], ["a"], "x"));
  assert.throws(() => assertExactly(["a", "b"], ["a"], "x"), /b/);
  assert.throws(() => assertExactly([], ["a"], "x"), /a/);
});
