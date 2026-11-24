import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import Yoga from "yoga-layout";

const require = createRequire(import.meta.url);
const ts = require("typescript");

// Evaluate the production style declarations. Yoga, not a CSS mock, computes sizes.
function loadStyles(filename) {
  let styles;
  const output = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  new Function("require", "exports", output)((specifier) => specifier === "react-native"
    ? { StyleSheet: { create(value) { styles = value; return value; } } }
    : specifier.endsWith("i18n/tx") ? { tx: (text) => text, txMark: (text) => text } : {}, {});
  return styles;
}

const panelStyles = loadStyles("src/components/VideoPanel.tsx");
const playerStyles = loadStyles("src/components/video/VideoPlayer.tsx");

function layoutVideo(availableWidth, videoHeight, controlsWidth, controlsHeight) {
  const root = Yoga.Node.create();
  root.setWidth(availableWidth);
  const makeNode = (parent, style) => {
    const node = Yoga.Node.create();
    if (style.width !== undefined) node.setWidth(style.width);
    if (style.height !== undefined) node.setHeight(style.height);
    if (style.maxWidth !== undefined) node.setMaxWidth(style.maxWidth);
    if (style.flex !== undefined) node.setFlex(style.flex);
    if (style.alignSelf !== undefined) {
      node.setAlignSelf(Yoga[`ALIGN_${style.alignSelf.toUpperCase()}`]);
    }
    parent.insertChild(node, parent.getChildCount());
    return node;
  };
  try {
    const panel = makeNode(root, panelStyles.container);
    const area = makeNode(panel, { ...panelStyles.videoArea, height: videoHeight });
    // VideoView 外面有一层放缩放变换的 View（对准舞者）；两层都要撑满视频区。
    const video = makeNode(makeNode(area, playerStyles.zoomLayer), playerStyles.video);
    // Text/icon measurement is the platform boundary. Controls have intrinsic
    // width; the native VideoView and its absolutely positioned labels do not.
    const controls = makeNode(panel, {});
    controls.setMeasureFunc(() => ({ width: controlsWidth, height: controlsHeight }));
    root.calculateLayout(availableWidth, undefined, Yoga.DIRECTION_LTR);
    return Object.fromEntries(Object.entries({ panel, area, video, controls })
      .map(([key, node]) => [key, node.getComputedLayout()]));
  } finally {
    root.freeRecursive();
  }
}

for (const scenario of [
  { name: "iPhone full player", width: 390, height: 220, controls: 345, expected: 390 },
  { name: "iPhone compact player", width: 354, height: 96, controls: 145, expected: 354 },
  { name: "player with no controls yet", width: 354, height: 220, controls: 0, expected: 354 },
  { name: "landscape player", width: 780, height: 360, controls: 345, expected: 780 },
  { name: "wide screen capped player", width: 1200, height: 480, controls: 345, expected: 960 },
]) {
  test(`${scenario.name}: the native picture fills its panel instead of collapsing`, () => {
    const result = layoutVideo(scenario.width, scenario.height, scenario.controls, 80);
    console.log(JSON.stringify({ scenario: scenario.name, ...result }));
    assert.equal(result.video.width, scenario.expected, "native picture must have usable width");
    assert.equal(result.video.height, scenario.height);
    assert.equal(result.area.width, result.panel.width);
    assert.equal(result.controls.width, result.panel.width);
    assert.equal(result.panel.left, (scenario.width - scenario.expected) / 2);
  });
}
