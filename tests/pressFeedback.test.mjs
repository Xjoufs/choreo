// 盲审第十轮 2.17：检查页、点名页、视频页有一半按钮按下去没有任何变化，慢一点的操作像没点中。
// 规矩（docs/design-system.md「触摸」）：能点的都用 PressableScale（或带按下样式的 Pressable）。下面列的几处不变样是有理由的。
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

const FOLDER = "src/components/workflow";
const FILES = [
  ...readdirSync(FOLDER).filter((name) => name.endsWith(".tsx")).map((name) => `${FOLDER}/${name}`),
  "src/screens/GuidedProjectEditor.tsx", "src/components/VideoPanel.tsx", "src/components/video/PlayerControls.tsx", "src/components/WebAlertHost.tsx",
];
/** 按下去本来就不该变样的：文件 → 几处、为什么。 */
const PLAIN = {
  [`${FOLDER}/PoseDebugBar.tsx`]: "开发时才有的调试条",
  [`${FOLDER}/ProjectOverflowMenu.tsx`]: "菜单外面那一整片看不见的收起区",
  "src/components/VideoPanel.tsx": "在画面上点四个角：点下去出现的角点就是反馈",
};

/** 每个 <Pressable …> 开始标签的全文。 */
function pressables(source) {
  const tags = [];
  for (let at = source.indexOf("<Pressable"); at >= 0; at = source.indexOf("<Pressable", at + 1)) {
    if (!/[\s>/]/.test(source[at + "<Pressable".length])) continue;
    let depth = 0, end = at;
    for (; end < source.length; end += 1) {
      if (source[end] === "{") depth += 1;
      else if (source[end] === "}") depth -= 1;
      else if (source[end] === ">" && depth === 0 && source[end - 1] !== "=") break;
    }
    tags.push(source.slice(at, end + 1));
  }
  return tags;
}

test("every button on the check, naming and video pages looks pressed while it is held", () => {
  const silent = Object.fromEntries(FILES
    .map((file) => [file, pressables(readFileSync(file, "utf8")).filter((tag) => !/\bpressed\b/.test(tag))])
    .filter(([, tags]) => tags.length > 0));
  assert.deepEqual(Object.keys(silent).sort(), Object.keys(PLAIN).sort(),
    Object.entries(silent).filter(([file]) => !(file in PLAIN)).map(([file, tags]) => `${file}: ${tags[0].slice(0, 160)}`).join("\n"));
  for (const [file, tags] of Object.entries(silent)) assert.equal(tags.length, 1, `${file}: ${PLAIN[file]}\n${tags.map((tag) => tag.slice(0, 120)).join("\n")}`);
});
