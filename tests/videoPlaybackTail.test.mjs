// 队形可以排到视频结束之后（Winter 2026-12-25：「视频放完后还能接着加队形」）。
// 这里钉住视频面板在「视频之后」那一段的行为：时间不被播放器拉回去、接着只走队形、画面上说明视频已放完。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
const require = createRequire(import.meta.url);
const ts = require('typescript');
const root = path.resolve(process.env.CHOREO_SOURCE_ROOT ?? '.');
function load(relative, stubs, extra = '') {
  const module = { exports: {} };
  const source = ts.transpileModule(readFileSync(path.join(root, relative), 'utf8') + extra, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  new Function('require', 'module', 'exports', source)(id => id in stubs ? stubs[id] : require(id), module, module.exports);
  return module.exports;
}
const { editorReducer, initialEditorState } = load('src/state/EditorContext.tsx', {}, '\nexport { editorReducer, initialEditorState };');
function nodes(node) {
  if (!node || typeof node !== 'object') return [];
  return [node, ...[node.props?.children].flat(Infinity).flatMap(nodes)];
}
const textOf = (tree) => tree.filter(n => n.type === 'Text').map(n => [n.props.children].flat(Infinity).join('')).join('|');

/** 视频长 10 秒的面板。effects 每次 render 后按依赖重跑（和 React 一样先清理再跑）。 */
function harness(panelProps = {}, start = {}) {
  let editor = { ...initialEditorState, ...start };
  let focused = true;
  let cursor = 0;
  const slots = [];
  const pending = [];
  const appState = [];
  const memo = (fn, deps) => {
    const i = cursor++;
    if (!slots[i] || deps.some((dep, j) => !Object.is(dep, slots[i].deps[j]))) slots[i] = { value: fn(), deps };
    return slots[i].value;
  };
  const jsx = (type, props) => ({ type, props });
  const react = { useMemo: memo, useCallback: (fn, deps) => memo(() => fn, deps),
    useRef: value => memo(() => ({ current: value }), []),
    useEffect: (fn, deps) => {
      const i = cursor++;
      const slot = slots[i] ?? (slots[i] = { deps: null, cleanup: undefined });
      if (slot.deps && deps && deps.length === slot.deps.length && deps.every((dep, j) => Object.is(dep, slot.deps[j]))) return;
      slot.deps = deps;
      pending.push(() => { slot.cleanup?.(); slot.cleanup = fn() ?? undefined; });
    },
    useState: initial => { const i = cursor++; if (!(i in slots)) slots[i] = initial; return [slots[i], value => { slots[i] = value; }]; } };
  const tx = (text, ...values) => text.replace(/\{(\d+)\}/g, (whole, index) => values[Number(index)] === undefined ? whole : String(values[Number(index)]));
  const component = load('src/components/VideoPanel.tsx', {
    react, 'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-native': { View: 'View', Text: 'Text', Pressable: 'Pressable', StyleSheet: { create: s => s, absoluteFill: {} }, useWindowDimensions: () => ({ width: 390, height: 844 }),
      AppState: { addEventListener: (_name, listener) => { appState.push(listener); return { remove() { appState.splice(appState.indexOf(listener), 1); } }; } } },
    'expo-router': { useIsFocused: () => focused },
    '@expo/vector-icons': { Feather: 'Feather' },
    '../state/useChoreography': { useChoreography: () => ({ state: { videoStatus: 'loaded', videoInfo: { uri: 'file:///clip.mp4', duration: 10, width: 1920, height: 1080 } }, dispatch() {} }) },
    '../state/useEditor': { useEditor: () => ({ state: editor, dispatch: action => { editor = editorReducer(editor, action); } }) },
    '../i18n/LanguageContext': { },
    '../i18n/tx': { txMark: (text) => text, tx },
    '../../i18n/tx': { txMark: (text) => text, tx },
    '../types': { MOCK_VIDEO_INFO: { duration: 65 } },
    '../utils/formatTime': load('src/utils/formatTime.ts', {}),
    './video/VideoPlayer': { __esModule: true, default: 'VideoPlayer' },
    './video/PlayerControls': { __esModule: true, default: 'PlayerControls' },
    './video/CompactScrubber': { __esModule: true, default: 'CompactScrubber' },
    './video/videoPlaybackState': {},
    './video/videoFocus': load('src/components/video/videoFocus.ts', {}),
    './workflow/ReviewPersonOverlay': { __esModule: true, default: 'ReviewPersonOverlay' },
  }).default;
  const h = {
    get state() { return editor; },
    appState,
    dispatch(action) { editor = editorReducer(editor, action); return h.render(); },
    setFocused(value) { focused = value; return h.render(); },
    /** 画一遍并把 effects 跑完；effect 里改了状态就再画，直到稳定。 */
    render(props) {
      if (props) Object.assign(panelProps, props);
      let tree;
      for (let round = 0; round < 6; round += 1) {
        const before = editor;
        cursor = 0;
        tree = nodes(component({ variant: 'compact', ...panelProps }));
        pending.splice(0).forEach(run => run());
        if (editor === before) break;
      }
      return tree;
    },
    player() { return h.render().find(n => n.type === 'VideoPlayer'); },
    note() { return h.render().find(n => n.props?.testID === 'video-ended-note'); },
    /** 墙上的钟走 ms 毫秒，每走一格重画一次（计时器里改了共用时间，页面会重画）。 */
    wait(t, ms) { for (let done = 0; done < ms; done += 100) { t.mock.timers.tick(100); h.render(); } },
  };
  return h;
}

test('watch from start gets readiness from this player even when the project was already loaded', () => {
  const events = [];
  const h = harness({ onPlayerReadyChange: (ready) => events.push(ready) });
  const notify = h.player().props.onPlaybackStateChange;
  assert.deepEqual(events, []);
  notify({ status: 'loading' });
  notify({ status: 'ready', hasVideoTrack: true });
  notify({ status: 'loading' });
  assert.deepEqual(events, [false, true, false]);
});
const timers = (t) => t.mock.timers.enable({ apis: ['setInterval', 'Date'] });

test('with formations after the video, the end of the video does not stop playback: the clock goes on to the last formation and stops there', (t) => {
  timers(t);
  const h = harness({ timelineEnd: 12.5, playsTail: true, hideControls: true }, { currentTime: 9.9, isPlaying: true });
  assert.equal(h.player().props.isPlaying, true);
  h.player().props.onEnd();
  h.render();
  assert.equal(h.state.currentTime, 10);
  assert.equal(h.state.isPlaying, true, 'still playing: only formations from here');
  assert.equal(h.player().props.isPlaying, false, 'the player itself is told to stop: calling play on a finished video restarts it from 0');
  assert.equal(h.player().props.currentTime, 10, 'and stays on its last frame');
  h.wait(t, 1000);
  assert.ok(Math.abs(h.state.currentTime - 11) < 0.01, `one second later the time is 11, got ${h.state.currentTime}`);
  assert.equal(h.state.isPlaying, true);
  assert.equal(h.player().props.currentTime, 10);
  h.wait(t, 2000);
  assert.equal(h.state.currentTime, 12.5, 'stops at the end of the last formation');
  assert.equal(h.state.isPlaying, false);
  h.wait(t, 1000);
  assert.equal(h.state.currentTime, 12.5, 'and does not run on');
});

test('past the video the player cannot pull the time back: its late reports and its "ended" are ignored', (t) => {
  timers(t);
  const h = harness({ timelineEnd: 20, playsTail: true, hideControls: true }, { currentTime: 4, isPlaying: false });
  h.dispatch({ type: 'SET_CURRENT_TIME', payload: 15 });
  assert.equal(h.player().props.currentTime, 10, 'the player is parked on its last frame');
  h.player().props.onTimeUpdate(10);
  h.player().props.onEnd();
  h.render();
  assert.equal(h.state.currentTime, 15, 'used to snap back to the end of the video');
  assert.equal(h.state.isPlaying, false);
  // 拖回视频里面：播放器重新说了算。
  h.dispatch({ type: 'SET_CURRENT_TIME', payload: 3 });
  assert.equal(h.player().props.currentTime, 3);
  h.player().props.onTimeUpdate(3.1);
  assert.equal(h.state.currentTime, 3.1);
});

// 浏览器里量到的（SE，从「跟视频看」回检查页）：时间从 0:57 跳回 0:08，播放器先补报了一次「我在 0:48」，
// 时间就停在 0:48 不动了，画面却是 0:08。
test('jumping back from past the video: a late report of the last frame does not leave the time stuck at the end', (t) => {
  timers(t);
  const h = harness({ timelineEnd: 20, playsTail: true, hideControls: true }, { currentTime: 15, isPlaying: false });
  h.dispatch({ type: 'SET_CURRENT_TIME', payload: 3 });
  h.player().props.onTimeUpdate(10); // 跳转前的最后一帧
  h.player().props.onEnd();
  h.render();
  assert.equal(h.note(), undefined);
  h.player().props.onTimeUpdate(3);
  assert.equal(h.state.currentTime, 3, 'the next real report counts');
});

test('the picture says the video is over while the time is past it, and only then', (t) => {
  timers(t);
  const h = harness({ timelineEnd: 20, playsTail: true, hideControls: true }, { currentTime: 10, isPlaying: false });
  assert.equal(h.note(), undefined, 'paused on the last frame: that frame is this moment');
  h.dispatch({ type: 'SET_CURRENT_TIME', payload: 15 });
  const note = h.note();
  assert.ok(note, 'shown past the video');
  assert.equal(note.props.pointerEvents, 'none');
  assert.match(textOf(nodes(note)), /视频已放完，这里只有队形/);
  h.dispatch({ type: 'SET_CURRENT_TIME', payload: 5 });
  assert.equal(h.note(), undefined);
});

test('play at the end of the video goes on with the formations; play at the end of the last formation starts over', (t) => {
  timers(t);
  const h = harness({ timelineEnd: 12, playsTail: true }, { currentTime: 10, isPlaying: false });
  const play = () => h.render().find(n => n.props?.accessibilityLabel === (h.state.isPlaying ? '暂停视频' : '播放视频')).props.onPress();
  play();
  h.render();
  assert.equal(h.state.currentTime, 10, 'not sent back to 0');
  assert.equal(h.state.isPlaying, true);
  h.wait(t, 500);
  play();
  h.render();
  assert.equal(h.state.isPlaying, false, 'pause in the tail pauses');
  const paused = h.state.currentTime;
  assert.ok(Math.abs(paused - 10.5) < 0.01, `paused at 10.5, got ${paused}`);
  h.wait(t, 500);
  assert.equal(h.state.currentTime, paused, 'the clock does not run while paused');
  play();
  h.wait(t, 3000);
  assert.equal(h.state.currentTime, 12);
  assert.equal(h.state.isPlaying, false);
  play();
  h.render();
  assert.equal(h.state.currentTime, 0, 'at the very end: from the top');
  assert.equal(h.state.isPlaying, true);
  assert.equal(h.player().props.isPlaying, true);
});

test('the tail follows the playback speed, stops when the app leaves the foreground, and does not run on a page that is covered', (t) => {
  timers(t);
  const h = harness({ timelineEnd: 30, playsTail: true, hideControls: true }, { currentTime: 10, isPlaying: true, playbackSpeed: 2 });
  h.render();
  h.wait(t, 1000);
  assert.ok(Math.abs(h.state.currentTime - 12) < 0.01, `2× for one second, got ${h.state.currentTime}`);
  h.setFocused(false);
  h.wait(t, 1000);
  assert.ok(Math.abs(h.state.currentTime - 12) < 0.01, 'a covered page does not move the shared clock (the page on top has its own panel)');
  h.setFocused(true);
  h.wait(t, 500);
  assert.ok(Math.abs(h.state.currentTime - 13) < 0.01, `runs again when it is back on top, got ${h.state.currentTime}`);
  assert.equal(h.appState.length, 1);
  h.appState[0]('background');
  h.render();
  assert.equal(h.state.isPlaying, false, 'leaving the foreground pauses, like the video does');
  assert.equal(h.appState.length, 0, 'the listener goes with the clock');
});

test('a page whose stage does not follow the time (the editor) stops at the end of the video and replays from 0, but keeps a time past the video', (t) => {
  timers(t);
  const h = harness({ timelineEnd: 20 }, { currentTime: 9.9, isPlaying: true });
  h.player().props.onEnd();
  h.render();
  assert.equal(h.state.currentTime, 10);
  assert.equal(h.state.isPlaying, false, 'as before');
  // 打开排在视频之后的队形：时间到那里，播放器的回报不把它拉回来。
  h.dispatch({ type: 'SET_CURRENT_TIME', payload: 15 });
  h.player().props.onTimeUpdate(10);
  h.player().props.onEnd();
  assert.equal(h.render().find(n => n.type === 'CompactScrubber').props.time, 10, 'the video’s own bar is full, not beyond its end');
  assert.match(textOf(h.render()), /0:10 \/ 0:10/, 'and its clock reads the end of the video');
  assert.equal(h.state.currentTime, 15);
  assert.ok(h.note());
  // 别处把播放打开了：这里没有东西可播，关掉，不让播放器从头自己放。
  h.dispatch({ type: 'SET_PLAYING', payload: true });
  assert.equal(h.state.isPlaying, false);
  h.render().find(n => n.props?.accessibilityLabel === '播放视频').props.onPress();
  h.render();
  assert.equal(h.state.currentTime, 0, 'play replays the video from the start');
  assert.equal(h.state.isPlaying, true);
});

test('without formations after the video nothing changes: the end stops playback and the player’s time is the time', (t) => {
  timers(t);
  for (const props of [{}, { timelineEnd: 10 }, { timelineEnd: 10.1, playsTail: true }, { timelineEnd: 4, playsTail: true }]) {
    const h = harness({ ...props }, { currentTime: 9.9, isPlaying: true });
    h.player().props.onEnd();
    h.render();
    assert.equal(h.state.currentTime, 10, JSON.stringify(props));
    assert.equal(h.state.isPlaying, false, JSON.stringify(props));
    h.wait(t, 500);
    assert.equal(h.state.currentTime, 10);
    // 时间不知怎么到了视频之后（比如换了一个短的视频）：播放器报的时间照旧把它拉回来。
    h.dispatch({ type: 'SET_CURRENT_TIME', payload: 14 });
    h.player().props.onTimeUpdate(10);
    assert.equal(h.state.currentTime, 10, JSON.stringify(props));
    assert.equal(h.note(), undefined);
  }
});

// 盲审第八轮 1.17 / 2.14：「跟视频看」的视频上也写编号；画面翻过来时编号跟着换到那个人身上。
test('mirrored: the numbers move with the people, and the overlay is told the moment and whether it is playing', () => {
  const label = { dancerId: 1, trackId: 'dancer-1', normalizedX: 0.2, normalizedY: 0.1, normalizedFootY: 0.8, normalizedHalfWidth: 0.05 };
  const h = harness({ hideControls: true, reviewLabels: [label] }, { currentTime: 4 });
  const overlay = () => h.render().find(n => n.type === 'ReviewPersonOverlay').props;
  assert.equal(overlay().labels[0], label);
  h.render({ mirrored: true });
  assert.deepEqual(overlay().labels, [{ ...label, normalizedX: 0.8 }]);
  // 牌子贴哪一侧按整段视频和这一刻定（planTagSides），停下来才按这一刻重挑：叠层要知道现在几点、是不是在放。
  assert.deepEqual([overlay().time, overlay().playing], [4, false]);
  h.dispatch({ type: 'SET_PLAYING', payload: true });
  h.dispatch({ type: 'SET_PLAYBACK_TIME', payload: 4.1 });
  assert.deepEqual([overlay().time, overlay().playing], [4.1, true]);
  h.dispatch({ type: 'SET_CURRENT_TIME', payload: 8 });
  assert.equal(overlay().time, 8);
});
