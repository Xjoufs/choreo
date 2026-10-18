import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
const require = createRequire(import.meta.url);
const ts = require("typescript");

function harness(width, height) {
  let cursor = 0;
  const slots = [], effects = [], actions = [], points = [];
  const memo = (fn, deps) => {
    const i = cursor++;
    if (!slots[i] || deps.some((dep, j) => dep !== slots[i].deps[j])) slots[i] = { value: fn(), deps };
    return slots[i].value;
  };
  const react = {
    useRef: (value) => memo(() => ({ current: value }), []), useMemo: memo,
    useCallback: (fn, deps) => memo(() => fn, deps),
    useState: (initial) => {
      const i = cursor++;
      if (!(i in slots)) slots[i] = initial;
      return [slots[i], (value) => { slots[i] = value; }];
    },
    useEffect: (fn, deps) => memo(() => { effects.push(fn); }, deps),
  };
  const props = { targetSelection: { points, onPoint: (point) => points.push(point) } };
  const jsx = (type, props) => ({ type, props });
  const stubs = {
    react, "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-native": { StyleSheet: { create: (s) => s }, View: "View", Text: "Text", Pressable: "Pressable", useWindowDimensions: () => ({ width: 390, height: 844 }) },
    "@expo/vector-icons": { Feather: "Feather" },
    "../state/useChoreography": { useChoreography: () => ({ state: { videoStatus: "loaded", videoInfo: { uri: "file:///sample.mp4", width, height } }, dispatch: (action) => actions.push(action) }) },
    "../state/useEditor": { useEditor: () => ({ state: { isPlaying: true, currentTime: 29, playbackSpeed: 1 }, dispatch: (action) => actions.push(action) }) },
    "../i18n/LanguageContext": { useTranslation: () => ({ t: (_, key) => key }) },
    "../types": { MOCK_VIDEO_INFO: { duration: 65 } },
    "../utils/formatTime": { formatTime: (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}` },
    "./video/VideoPlayer": { __esModule: true, default: "VideoPlayer" },
    "./video/PlayerControls": { __esModule: true, default: "PlayerControls" },
    "./video/videoPlaybackState": {},
    "./workflow/ReviewPersonOverlay": { __esModule: true, default: "ReviewPersonOverlay" },
  };
  const module = { exports: {} };
  const source = ts.transpileModule(readFileSync("src/components/VideoPanel.tsx", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  new Function("require", "module", "exports", source)((id) => {
    assert.ok(id in stubs, id); return stubs[id];
  }, module, module.exports);
  const render = () => {
    cursor = 0;
    const tree = module.exports.default(props);
    effects.splice(0).forEach((effect) => effect());
    return tree;
  };
  return { render, points, actions };
}
function nodes(node) {
  if (!node || typeof node !== "object") return [];
  return [node, ...[node.props?.children].flat(Infinity).flatMap(nodes)];
}
function get(tree, predicate) { return nodes(tree).find(predicate); }

for (const [width, height] of [[1920, 1080], [1080, 1920], [1000, 1000]]) {
  test(`first-frame selection maps contain geometry ${width}x${height} and ignores unready/letterbox taps`, () => {
    const h = harness(width, height);
    let tree = h.render();
    get(tree, (n) => n.props?.nativeID === "video-container-area").props.onLayout({ nativeEvent: { layout: { width: 360, height: 240 } } });
    tree = h.render();
    const player = get(tree, (n) => n.type === "VideoPlayer");
    assert.equal(player.props.currentTime, 0);
    assert.equal(player.props.isPlaying, false);
    assert.equal(get(tree, (n) => n.type === "PlayerControls"), undefined);
    const hit = () => get(h.render(), (n) => n.props?.accessibilityLabel === "在首帧选择舞者");
    hit().props.onPress({ nativeEvent: { locationX: 180, locationY: 120 } });
    assert.equal(h.points.length, 0);
    player.props.onPlaybackStateChange({ status: "ready" });
    hit().props.onPress({ nativeEvent: { locationX: 180, locationY: 120 } });
    assert.deepEqual(h.points, [{ x: .5, y: .5 }]);
    hit().props.onPress({ nativeEvent: { locationX: 0, locationY: 0 } });
    assert.equal(h.points.length, 1);
    const before = h.actions.length;
    player.props.onTimeUpdate(29);
    assert.equal(h.actions.length, before);
    player.props.onPlaybackStateChange({ status: "error", message: "decode failed" });
    hit().props.onPress({ nativeEvent: { locationX: 180, locationY: 120 } });
    assert.equal(h.points.length, 1);
  });
}
