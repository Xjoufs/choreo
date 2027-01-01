import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { harness } from "./support/videoPlayerHarness.mjs";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const root = path.resolve(process.env.CHOREO_SOURCE_ROOT ?? ".");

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

test("history back does not start a play request inherited from the departing editor", () => {
  const h = harness();
  h.render({ currentTime: 10, isPlaying: true, seekRequestId: 1 });
  h.setFocused(false);
  h.render({ isPlaying: false });
  h.render({ isPlaying: true, currentTime: 11.5, seekRequestId: 2 });
  const returning = h.calls.length;
  h.setFocused(true);
  h.render();
  h.render({ playbackSpeed: 1.5 });
  h.render({ currentTime: 10, seekRequestId: 3, isPlaying: false });
  assert.equal(h.player.currentTime, 10);
  assert.deepEqual(h.calls.slice(returning).filter(call => call === "play" || call.startsWith("rate=")), []);
  h.render({ isPlaying: true });
  assert.equal(h.player.playing, true, "a new request from this page plays normally");
  assert.equal(h.player.rate, 1.5);
});

test("covering and uncovering an uninterrupted local playback request still resumes it", () => {
  const h = harness();
  h.render({ isPlaying: true });
  h.setFocused(false);
  h.render();
  assert.equal(h.player.playing, false);
  h.setFocused(true);
  h.render();
  assert.equal(h.player.playing, true);
});

test("refocus applies the other route's playback time once even without a new seek command", () => {
  const h = harness();
  h.render({ currentTime: 3, seekRequestId: 1 });
  for (const target of [8.3, 8.5]) {
    const original = h.player.currentTime;
    h.listeners.timeUpdate({ currentTime: original });
    h.setFocused(false);
    h.render({ isPlaying: true, currentTime: target });
    assert.equal(h.player.currentTime, original);
    h.setFocused(true);
    h.render({ isPlaying: false });
    assert.equal(h.player.currentTime, target);
    assert.equal(h.player.playing, false);
    h.player.currentTime = target + 0.1;
    h.render({ currentTime: target - 0.1 });
    assert.equal(h.player.currentTime, target + 0.1, "delayed feedback is still not a seek");
  }
});

test("a covered player's events stay local, including a first frame received only while covered", () => {
  const h = harness();
  const durations = [];
  const tree = h.render({ onDurationChange: value => durations.push(value) });
  const { statusChange, sourceLoad, videoTrackChange } = h.listeners;
  h.setFocused(false);
  h.render();
  statusChange({ status: "error", error: { message: "stale" } });
  statusChange({ status: "loading" });
  sourceLoad({ videoSource: "file:///video.mp4", availableVideoTracks: [{}], duration: 89 });
  videoTrackChange({ videoTrack: {} });
  statusChange({ status: "readyToPlay" });
  tree.props.children.props.onFirstFrameRender();
  assert.deepEqual(h.states, []);
  assert.deepEqual(durations, []);

  h.player.duration = 10.25;
  h.setFocused(true);
  h.render();
  h.render({ onDurationChange: value => durations.push(value) });
  assert.deepEqual(h.states, [{ status: "ready", hasVideoTrack: true }]);
  assert.deepEqual(durations, [10.25], "use the current duration instead of replaying the old event");
  h.listeners.sourceLoad({ videoSource: "file:///video.mp4", availableVideoTracks: [{}], duration: 12 });
  assert.deepEqual(durations, [10.25, 12]);
});

test("returning from another player's error restores this player's ready state", () => {
  const h = harness();
  h.render().props.children.props.onFirstFrameRender();
  h.setFocused(false);
  h.render();
  h.setFocused(true);
  const restored = [];
  h.render({ onPlaybackStateChange: state => restored.push(state) });
  h.render({ onPlaybackStateChange: state => restored.push(state) });
  assert.deepEqual(restored, [{ status: "ready", hasVideoTrack: true }]);
});

test("a retry rejection while covered is shown on return only for that same player", async () => {
  for (const replace of [false, true]) {
    const h = harness();
    h.render();
    let reject;
    h.player.replaceAsync = () => new Promise((_, fail) => { reject = fail; });
    h.render({ reloadRequest: { id: 1, uri: "file:///video.mp4" } });
    h.setFocused(false);
    h.render();
    reject(new Error("covered retry"));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(h.states, []);
    h.setFocused(true);
    h.render(replace ? { uri: "file:///replacement.mp4" } : {});
    assert.deepEqual(h.states, replace ? [] : [{ status: "error", message: "covered retry" }]);
  }
});

test("a pause caused by covering the route cannot later stop foreground playback", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = harness();
  const pauses = [];
  h.render({ isPlaying: true, onNativePause: () => pauses.push(true) });
  h.listeners.playingChange({ isPlaying: false });
  h.setFocused(false);
  h.render();
  h.listeners.playingChange({ isPlaying: false });
  h.setFocused(true);
  h.render();
  h.player.playing = false; // 重新开播还在缓冲，原生控件还没确认开始。
  t.mock.timers.tick(500);
  assert.deepEqual(pauses, []);
});

test("an old native stop cannot pause a replacement video", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = harness();
  const pauses = [];
  h.render({ isPlaying: true, onNativePause: () => pauses.push(true) });
  h.player.playing = false;
  h.listeners.playingChange({ isPlaying: false });
  h.render({ uri: "file:///replacement.mp4" });
  t.mock.timers.tick(500);
  assert.deepEqual(pauses, []);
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

// 设计稿 H-08 / 审查 C-11：原生播放器自己停下（拔耳机、系统音频打断）超过半秒，同步成暂停；缓冲一下就恢复的不算。
test("a native stop that lasts reports a pause; a brief stall does not", async () => {
  const h = harness();
  const pauses = [];
  h.render({ isPlaying: true, onNativePause: () => pauses.push(true) });
  assert.equal(h.player.playing, true);
  h.player.playing = false;
  h.listeners.playingChange({ isPlaying: false });
  h.player.playing = true;
  h.listeners.playingChange({ isPlaying: true });
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.deepEqual(pauses, [], "a stall that recovers is not a pause");
  h.player.playing = false;
  h.listeners.playingChange({ isPlaying: false });
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.deepEqual(pauses, [true]);
  h.unmount();
});

// 盲审第九轮 3.7：镜像以前写在 <video> 自己身上，网页上 expo-video 把那种样式丢掉，编号翻了、画面没翻。
test("mirrored, the picture is flipped on the layer that also zooms it, and the flip happens before the zoom", () => {
  const h = harness();
  const flat = (style) => Object.assign({}, ...[style].flat(Infinity).filter(Boolean));
  const plain = h.render();
  assert.equal(flat(plain.props.style).transform, undefined);
  const layer = h.render({ mirrored: true });
  assert.deepEqual(flat(layer.props.style).transform, [{ scaleX: -1 }]);
  assert.equal(layer.props.children.type, "VideoView");
  assert.equal(flat(layer.props.children.props.style).transform, undefined, "nothing on the video element itself: the web drops it there");
  const zoom = { scale: 2, translateX: 30, translateY: -10 };
  assert.deepEqual(flat(h.render({ zoom }).props.style).transform, [{ translateX: 30 }, { translateY: -10 }, { scale: 2 }, { scaleX: -1 }]);
  assert.deepEqual(flat(h.render({ mirrored: false }).props.style).transform, [{ translateX: 30 }, { translateY: -10 }, { scale: 2 }]);
});
