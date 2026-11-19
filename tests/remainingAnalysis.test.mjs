import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const sourceRoot = path.resolve(process.env.CHOREO_SOURCE_ROOT ?? '.');
const fixtureSource = readFileSync(path.join(sourceRoot, 'tests/guidedWorkflowInteractions.test.mjs'), 'utf8');
const body = fixtureSource.slice(fixtureSource.indexOf('function harness('), fixtureSource.indexOf('\ntest("effect harness'));
const harness = new Function('require', 'ts', 'sourceRoot', 'path', 'existsSync', 'readFileSync', 'assert', `${body}\nreturn harness;`)(require, ts, sourceRoot, path, existsSync, readFileSync, assert);
const find = (node, predicate) => !node || typeof node !== 'object' ? null : predicate(node) ? node : [node.props?.children].flat(Infinity).map(child => find(child, predicate)).find(Boolean) ?? null;
const text = node => typeof node === 'string' || typeof node === 'number' ? String(node) : [node?.props?.children].flat(Infinity).filter(child => child != null).map(text).join(' ');
const tick = () => new Promise(resolve => setImmediate(resolve));

function project() {
  const base = harness().state;
  const formations = [0, 5].map((videoTime, index) => ({
    formationId: `f${index}`, name: `Formation ${index}`, videoTime,
    dancers: [{ id: 1, x: 50, y: 50, name: 'One' }],
    isAIGenerated: true, needsReview: false,
  }));
  const transition = { transitionId: 't01', fromFormationId: 'f0', toFormationId: 'f1', startTime: 0, endTime: 5, duration: 5, needsReview: true };
  return { ...base, videoStatus: 'loaded', videoInfo: { uri: 'file:///stage.mov', duration: 20 },
    choreography: { ...base.choreography, formations }, formationTransitions: [transition] };
}

function reviewHarness(state = project()) {
  const h = harness(state);
  const component = h.load('src/components/workflow/ReviewStep.tsx').default;
  const displayed = state.reviewSource === 'preview' ? state.analysisPreview : state;
  const target = { source: state.reviewSource, processedAt: state.analysisPreview?.processedAt };
  const props = { pendingApplication: state.reviewSource === 'preview',
    onConfirmFormationReview: formationId => h.dispatch({ type: 'CONFIRM_FORMATION_REVIEW', payload: formationId, target }),
    onConfirmTransitionReview: transitionId => h.dispatch({ type: 'CONFIRM_TRANSITION_REVIEW', payload: transitionId, target }),
  };
  const render = () => h.render(component, props);
  render();
  const sequence = h.load('src/components/workflow/reviewSequenceModel.ts').buildReviewSequence(displayed.formations ?? displayed.choreography.formations, displayed.formationTransitions, 20);
  const select = id => find(render(), node => node.type === 'FormationReviewSequence').props.onSelect(sequence.find(item => item.id === id));
  return { h, render, select };
}

// 2026-11-12：过渡不再单独成卡（用户要求去掉队形之间的过渡卡），改在它走向的那个队形的卡上确认。
test('a transition-only review requirement remains visible and can be confirmed on the card of the formation it leads to', () => {
  const { h, render, select } = reviewHarness();
  assert.doesNotMatch(text(render()), /队形已经准备好/, 'Pending transition must not be announced as fully ready');
  select('f1');
  const button = find(render(), node => node.props?.accessibilityLabel === '过渡正确');
  assert.ok(button, 'The selected pending transition needs an explicit confirmation action');
  button.props.onPress();
  assert.equal(h.state.formationTransitions[0].needsReview, false);
  assert.deepEqual(h.actions.map(action => action.type), ['CONFIRM_TRANSITION_REVIEW']);
  assert.equal(find(render(), node => node.props?.accessibilityLabel === '过渡正确'), null);
  h.dispatch({ type: 'UNDO_FORMATION_EDIT' });
  assert.equal(h.state.formationTransitions[0].needsReview, true);
});

test('the rendered transition confirmation label has readable contrast on its button', () => {
  const { render, select } = reviewHarness();
  select('f1');
  const button = find(render(), node => node.props?.accessibilityLabel === '过渡正确');
  assert.ok(button);
  const luminance = hex => {
    const values = hex.slice(1).match(/../g).map(channel => parseInt(channel, 16) / 255)
      .map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
    return values[0] * .2126 + values[1] * .7152 + values[2] * .0722;
  };
  // 按钮里现在是图标 + 文字：取文字那一个。
  const label = [button.props.children].flat(Infinity).find(child => child?.type === 'Text');
  const foreground = luminance(label.props.style.color);
  // 按钮现在在队形卡上，样式是按下状态的函数：取未按下时的样式再读底色。
  const resolved = [typeof button.props.style === 'function' ? button.props.style({ pressed: false }) : button.props.style]
    .flat(Infinity).filter(Boolean).reduce((merged, part) => ({ ...merged, ...part }), {});
  const background = luminance(resolved.backgroundColor);
  const contrast = (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05);
  assert.ok(contrast >= 4.5, `Observed label contrast: ${contrast.toFixed(2)}:1`);
});

test('confirming a preview transition never confirms the matching current-work transition', () => {
  const state = project();
  state.analysisPreview = { applicationStatus: 'preview', processedAt: 'preview-1',
    formations: state.choreography.formations, formationTransitions: state.formationTransitions,
    formationMarkers: [], segments: [], frames: [], sampleFps: 1 };
  state.reviewSource = 'preview';
  const { h, render, select } = reviewHarness(state);
  select('f1');
  const button = find(render(), node => node.props?.accessibilityLabel === '过渡正确');
  assert.ok(button, 'Preview transitions need the same direct confirmation action');
  button.props.onPress();
  assert.equal(h.state.analysisPreview.formationTransitions[0].needsReview, false);
  assert.equal(h.state.formationTransitions[0].needsReview, true);
});

test('a missing video prevents transition approval without hiding the pending requirement', () => {
  const state = project();
  state.videoStatus = 'error';
  state.videoInfo = null;
  const { h, render, select } = reviewHarness(state);
  select('f1');
  assert.equal(find(render(), node => node.props?.accessibilityLabel === '过渡正确'), null);
  assert.match(text(render()), /过渡.*确认|过渡.*复核/);
  assert.equal(h.state.formationTransitions[0].needsReview, true);
});

test('combined formation and inbound-transition approval explicitly names both before approving both', () => {
  const state = project();
  state.choreography.formations[1].needsReview = true;
  const { h, render, select } = reviewHarness(state);
  select('f1');
  const button = find(render(), node => node.props?.accessibilityLabel === '队形与过渡正确');
  assert.ok(button, 'The combined action must disclose that it also approves the inbound transition');
  button.props.onPress();
  assert.equal(h.state.choreography.formations[1].needsReview, false);
  assert.equal(h.state.formationTransitions[0].needsReview, false);
});

// 人数框只在有视频检测模块时出现：invalid 用一个不该被调用的检测模块；valid 用 mock 检测走到第一次点名。
function countHarness({ mockDetection = false } = {}) {
  const native = { detectCalls: 0,
    detectVideo: async () => { native.detectCalls += 1; throw new Error('detection must not start'); },
    extractVideoFrame: async () => { throw new Error('no frame'); },
    cancelDetection() {} };
  const h = harness(project(), { platform: 'ios', stubs: { 'expo-modules-core': { requireNativeModule: () => {
    if (mockDetection) throw new Error("Cannot find native module 'ChoreoPose'");
    return native;
  } } } });
  const hook = h.load('src/hooks/useAutoFormationAnalysis.ts').useAutoFormationAnalysis;
  return { h, hook, native };
}

for (const input of ['2.5', '2people', '1e2', '0', '16']) {
  test(`iOS dancer count rejects non-integer text ${JSON.stringify(input)} rather than truncating it`, async () => {
    const { h, hook, native } = countHarness();
    const pending = h.render(hook).run(h.state.videoInfo);
    h.prompts[0][2].find(button => button.text === '下一步').onPress(input);
    await tick();
    const naming = h.render(hook).anchorNaming;
    h.prompts[1]?.[2][0].onPress();
    await pending;
    assert.equal(native.detectCalls, 0, 'Invalid count must not start detection with a silently changed person count');
    assert.equal(naming, null);
    // 2026-11-13：填错了原地再问一次（不再弹"人数无效"后整个取消，让用户从头点"开始分析"）。
    assert.equal(h.prompts.length, 2, 'the count is asked again in place');
    assert.match(h.prompts[1][1], /不是 1 到 15 的整数/);
    assert.deepEqual(h.alerts, []);
    assert.equal(h.state.activeAnalysisRequestId, null);
  });
}

for (const [input, people] of [['3', 3], ['１２', 12], ['15', 15]]) test(`a valid iOS dancer count ${JSON.stringify(input)} keeps the intended target count`, async () => {
  const previous = process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE;
  process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE = '1';
  try {
    const { h, hook } = countHarness({ mockDetection: true });
    const pending = h.render(hook).run(h.state.videoInfo);
    h.prompts[0][2].find(button => button.text === '下一步').onPress(input);
    let naming = null;
    for (let i = 0; i < 400 && !naming; i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
      naming = h.render(hook).anchorNaming;
    }
    assert.ok(naming, 'a valid count reaches the first naming');
    assert.equal(naming.expectedPeople, people);
    h.render(hook).cancel();
    await pending;
    assert.deepEqual(h.alerts, []);
  } finally {
    if (previous === undefined) delete process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE;
    else process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE = previous;
  }
});
