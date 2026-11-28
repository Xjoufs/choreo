// 播放器（VideoPlayer）界面测试共用的宿主：执行真实的 effect，只替换 hook 调度和原生播放控件。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const root = path.resolve(process.env.CHOREO_SOURCE_ROOT ?? ".");

// Execute production React effects, substituting only hooks and native widgets.
// Expo iOS 3.0.16 writes AVPlayer.rate when playbackRate is assigned, even paused.
export function harness() {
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
    "react-native-safe-area-context": { SafeAreaView: "SafeAreaView", SafeAreaProvider: "SafeAreaProvider", useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) },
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
