import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const root = path.resolve(process.env.CHOREO_SOURCE_ROOT ?? ".");

// Execute production React effects, substituting only hooks and native widgets.
// Expo iOS 3.0.16 writes AVPlayer.rate when playbackRate is assigned, even paused.
function harness() {
  let cursor = 0;
  let focused = true;
  let pending = [];
  const slots = [];
  const listeners = {};
  const calls = [];
  const updates = [];
  const ends = [];
  const states = [];
  const players = [];
  const memo = (factory, deps) => {
    const i = cursor++;
    if (!slots[i] || deps.some((dep, j) => !Object.is(dep, slots[i].deps[j]))) {
      slots[i] = { value: factory(), deps };
    }
    return slots[i].value;
  };
  const effect = (layout) => (callback, deps) => {
    const i = cursor++;
    if (!slots[i] || deps.some((dep, j) => !Object.is(dep, slots[i].deps[j]))) {
      const slot = { deps, layout, cleanup: slots[i]?.cleanup };
      slots[i] = slot;
      pending.push({ slot, callback });
    }
  };
  const react = { useMemo: memo, useRef: (value) => memo(() => ({ current: value }), []),
    useEffect: effect(false), useLayoutEffect: effect(true) };
  const makePlayer = () => {
    const player = { playing: false, released: false, rate: 1,
      play() { assert.equal(this.released, false); this.playing = true; calls.push("play"); },
      pause() { assert.equal(this.released, false); this.playing = false; calls.push("pause"); },
      release() { this.released = true; calls.push("release"); },
      set playbackRate(value) { assert.equal(this.released, false); this.rate = value; this.playing = value !== 0; calls.push(`rate=${value}`); },
    };
    players.push(player);
    return player;
  };
  const stubs = {
    "../i18n/tx": { txMark: (text) => text, tx: (text, ...values) => text.replace(/\{(\d+)\}/g, (whole, index) => values[Number(index)] === undefined ? whole : String(values[Number(index)])) },
    "../../i18n/tx": { txMark: (text) => text, tx: (text, ...values) => text.replace(/\{(\d+)\}/g, (whole, index) => values[Number(index)] === undefined ? whole : String(values[Number(index)])) },
    react,
    "react/jsx-runtime": { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
    "react-native": { View: "View", StyleSheet: { create: (styles) => styles } },
    "expo-router": { useIsFocused: () => focused },
    expo: { useEventListener: (_player, name, callback) => { listeners[name] = callback; } },
    "expo-video": { VideoView: "VideoView", useVideoPlayer(source, setup) {
      const holder = react.useRef(null);
      const player = memo(() => {
        holder.current?.release();
        holder.current = makePlayer();
        setup(holder.current);
        return holder.current;
      }, [JSON.stringify(source)]);
      // SDK registers passive release before the caller's effects.
      react.useEffect(() => () => holder.current.release(), []);
      return player;
    } },
    "./MockVideoPlayer": { __esModule: true, default: "MockVideoPlayer" },
  };
  const cache = new Map();
  function load(file) {
    if (cache.has(file)) return cache.get(file);
    const module = { exports: {} };
    const output = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
    } }).outputText;
    new Function("require", "module", "exports", output)((name) => {
      if (name in stubs) return stubs[name];
      assert.ok(name.startsWith("./"), name);
      return load(path.resolve(path.dirname(file), `${name}.ts`));
    }, module, module.exports);
    cache.set(file, module.exports);
    return module.exports;
  }
  const component = load(path.join(root, "src/components/video/VideoPlayer.tsx")).default;
  let props = { uri: "file:///video.mp4", isPlaying: false, playbackSpeed: 1, currentTime: 0,
    onTimeUpdate: (time) => updates.push(time), onEnd: () => ends.push(true), onSeek() {},
    onPlaybackStateChange: (state) => states.push(state) };
  return { calls, updates, ends, states, listeners, players,
    get player() { return players.at(-1); },
    setFocused(value) { focused = value; },
    render(next = {}) {
      props = { ...props, ...next };
      cursor = 0;
      pending = [];
      const tree = component(props);
      for (const layout of [true, false]) {
        const group = pending.filter((entry) => entry.slot.layout === layout);
        group.forEach(({ slot }) => slot.cleanup?.());
        group.forEach(({ slot, callback }) => { slot.cleanup = callback(); });
      }
      return tree;
    },
    unmount() {
      for (const layout of [true, false]) slots.filter((slot) => slot.layout === layout).forEach((slot) => slot.cleanup?.());
    },
  };
}

test("native-boundary rate behavior matches the installed Expo iOS setter", () => {
  const swift = readFileSync("node_modules/expo-video/ios/VideoPlayer.swift", "utf8");
  assert.match(swift, /var playbackRate:[\s\S]*?ref\.rate = playbackRate/);
});

test("paused mount and paused speed changes never start the native player", () => {
  const h = harness();
  h.render();
  assert.equal(h.player.playing, false, "first-frame selection must remain paused after all effects");
  h.render({ playbackSpeed: 2 });
  assert.equal(h.player.playing, false);
  assert.ok(!h.calls.some((call) => call.startsWith("rate=")), "do not briefly resume a paused AVPlayer by writing rate");
});

test("explicit playback uses the selected speed and still pauses normally", () => {
  const h = harness();
  h.render({ isPlaying: true });
  h.render({ playbackSpeed: 1.5 });
  assert.equal(h.player.playing, true);
  assert.equal(h.player.rate, 1.5);
  h.render({ isPlaying: false });
  assert.equal(h.player.playing, false);
});

test("covered route cannot play or overwrite the active editor time", () => {
  const h = harness();
  h.render({ isPlaying: true });
  const lateTime = h.listeners.timeUpdate;
  const lateEnd = h.listeners.playToEnd;
  h.setFocused(false);
  h.render();
  assert.equal(h.player.playing, false);
  h.render({ playbackSpeed: 2, currentTime: 13 });
  assert.equal(h.player.playing, false, "foreground video controls must not start a retained background player");
  lateTime({ currentTime: 99 });
  lateEnd();
  assert.deepEqual(h.updates, []);
  assert.deepEqual(h.ends, []);
  h.setFocused(true);
  h.render({ isPlaying: false });
  assert.equal(h.player.playing, false);
});

test("unmount pauses before SDK release and ignores late native events", () => {
  const h = harness();
  const tree = h.render({ isPlaying: true });
  h.calls.length = 0;
  h.unmount();
  assert.deepEqual(h.calls, ["pause", "release"]);
  h.listeners.timeUpdate({ currentTime: 9 });
  h.listeners.playToEnd();
  h.listeners.statusChange({ status: "error", error: { message: "late error" } });
  // 最外面是放缩放变换的一层 View，里面才是 VideoView。
  assert.equal(typeof tree.props.children.props.onFirstFrameRender, "function");
  tree.props.children.props.onFirstFrameRender();
  assert.deepEqual(h.updates, []);
  assert.deepEqual(h.ends, []);
  assert.deepEqual(h.states, []);
});

test("source replacement cleans up the current player, not an already released instance", () => {
  const h = harness();
  h.render({ isPlaying: true });
  h.render({ uri: "file:///replacement.mp4", isPlaying: false });
  assert.equal(h.players[0].released, true);
  assert.equal(h.player.playing, false);
  h.calls.length = 0;
  h.unmount();
  assert.deepEqual(h.calls, ["pause", "release"]);
});
