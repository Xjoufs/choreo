import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { harness } from "./support/guidedWorkflowHarness.mjs";

const require = createRequire(import.meta.url);
const ts = require('typescript');
const sourceRoot = path.resolve(process.env.CHOREO_SOURCE_ROOT ?? '.');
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

function reviewHarness(state = project(), overrides = {}) {
  const h = harness(state, overrides);
  const component = h.load('src/components/workflow/ReviewStep.tsx').default;
  const displayed = state.reviewSource === 'preview' ? state.analysisPreview : state;
  const target = { source: state.reviewSource, processedAt: state.analysisPreview?.processedAt };
  const props = { pendingApplication: state.reviewSource === 'preview',
    onConfirmFormationReview: formationId => h.dispatch({ type: 'CONFIRM_FORMATION_REVIEW', payload: formationId, target }),
    onConfirmTransitionReview: transitionId => h.dispatch({ type: 'CONFIRM_TRANSITION_REVIEW', payload: transitionId, target }),
  };
  const render = () => h.render(component, props);
  render();
  const sequence = h.load('src/components/workflow/reviewSequenceModel.ts').buildReviewSequence(displayed.formations ?? displayed.choreography.formations, displayed.formationTransitions);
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

// 2026-12-24 盲审第三轮 1.20：句子写「1、6 号…站位可能偏」，队形图上只有 1 号有橙色虚线圈。
// 句子点到的人和「前后位置没把握」的人画同一个圈；只加在显示上，存着的队形不动；确认以后跟着句子一起没了。
test('the dancers the hint names get the same ring on the stage as the ones marked depth-uncertain', () => {
  const state = project();
  const dancers = [1, 2, 6].map((id) => ({ id, x: id * 10, y: 50, name: String(id), ...(id === 1 ? { depthUncertain: true } : {}) }));
  state.choreography.formations = state.choreography.formations.map((formation, index) => index === 1
    ? { ...formation, dancers, needsReview: true, reviewReasons: [{ kind: 'posture', dancerIds: [1, 6] }] }
    : { ...formation, dancers: dancers.map(({ depthUncertain, ...dancer }) => dancer) });
  state.formationTransitions = [];
  const { h, render, select } = reviewHarness(state);
  select('f1');
  const ringed = () => find(render(), node => node.type === 'FormationReviewSequence').props.formations
    .map(formation => formation.dancers.filter(dancer => dancer.depthUncertain).map(dancer => dancer.id));

  assert.match(text(render()), /1、6 号当时在画面里明显变矮/);
  // 圈是什么由舞台自己写在框里（盲审第十轮 1.5，见 stageLabels.test.mjs），页面上不再另占一行。
  assert.doesNotMatch(text(render()), /虚线圈/);
  assert.deepEqual(ringed(), [[], [1, 6]], 'both named dancers are ringed; the other formation is untouched');
  assert.deepEqual(h.state.choreography.formations[1].dancers.map(dancer => Boolean(dancer.depthUncertain)), [true, false, false], 'the stored formation is not changed');

  find(render(), node => node.props?.accessibilityLabel === '队形正确').props.onPress();
  select('f1');
  // 主人 2026-12-25 11:21 定：点过「正确」的队形，圈全部去掉，不管带圈的人有没有被摆过（规则在 reducer 里，这里看页面跟上了没有）。
  // 以前只去掉句子带来的 6 号的圈，1 号的还留着（盲审第六轮 1.3 / 4.11）。
  assert.deepEqual(ringed(), [[], []], 'once confirmed nobody in this formation is ringed');
  assert.deepEqual(h.state.choreography.formations[1].dancers.map(dancer => Boolean(dancer.depthUncertain)), [false, false, false]);
  const note = () => find(render(), node => node.props?.testID === 'review-ring-note');
  assert.equal(note(), null, 'no ring left, so nothing to explain');
  assert.doesNotMatch(text(render()), /明显变矮/);
  // 撤销确认以后，回到待确认时的样子：圈和那一句都回来。
  select('f0');
  assert.equal(note(), null);
  h.dispatch({ type: 'UNDO_FORMATION_EDIT' });
  select('f1');
  assert.deepEqual(ringed(), [[], [1, 6]]);
  assert.equal(note(), null, 'pending again: the review sentence is back instead');
  assert.match(text(render()), /1、6 号当时在画面里明显变矮/);
});

// 盲审第十轮 1.2：开着「原始站位」去改队形，回来图没变，名字变了。人改过站位的队形照改过的画，也就没有另一份可切。
test('a formation whose places the user changed is drawn as changed even with 「原始站位」 on, and offers no other version', () => {
  const place = (x) => [{ id: 1, x, y: 50, name: '1' }, { id: 2, x: 80, y: 50, name: '2' }];
  const state = project();
  const recognised = state.choreography.formations.map(formation => ({ ...formation, dancers: place(30), rawDancers: place(25), isAIGenerated: true, isManuallyEdited: false, needsReview: false }));
  state.autoAnalysis = { ...state.autoAnalysis, formations: recognised };
  state.choreography.formations = recognised.map((formation, index) => index === 1 ? { ...formation, dancers: place(60), isManuallyEdited: true }
    : { ...formation, name: '副歌', isManuallyEdited: true });
  state.formationTransitions = [];
  const { render, select } = reviewHarness(state, { stubs: { useProjectViewFlag: { useProjectViewFlag: () => [true, () => {}, true],
    formationsForView: harness().load('src/cv/viewOptions.ts').formationsForView } } });
  const drawn = () => find(render(), node => node.type === 'FormationReviewSequence').props.formations.map(formation => formation.dancers[0].x);
  const canSwitch = () => find(render(), node => node.props?.accessibilityLabel === '显示识别到的原始站位') !== null;
  select('f0');
  assert.deepEqual(drawn(), [25, 60], 'renamed only: still what was recognised; moved: as the user left it');
  assert.equal(canSwitch(), true);
  select('f1');
  assert.equal(canSwitch(), false);
});

// 圈还会留在一种队形上：从来没有待确认过（没有「正确」可点）却带圈的。这种队形要有一句自己的说明：是什么没把握、要改怎么改；
// 不是待办，不用「待确认」的黄色。说明里写的那条路是真的：把带圈的人拖开，圈去掉。
test('the way out the ring note names really removes the ring', () => {
  const state = project();
  state.choreography.formations = state.choreography.formations.map((formation, index) => index === 1
    ? { ...formation, dancers: [{ id: 1, x: 30, y: 50, name: '1', depthUncertain: true }, { id: 2, x: 60, y: 50, name: '2', depthUncertain: true }, { id: 3, x: 80, y: 50, name: '3', depthUncertain: true }] }
    : formation);
  state.formationTransitions = [];
  const { h, render, select } = reviewHarness(state);
  select('f1');
  const note = () => text(find(render(), node => node.props?.testID === 'review-ring-note'));
  assert.match(note(), /^带圈的几位离镜头的远近没认准/, 'more than two: no list of numbers');
  const moved = h.state.choreography.formations[1].dancers.map(dancer => dancer.id === 3 ? { ...dancer, x: 70, y: 60 } : dancer);
  h.dispatch({ type: 'UPDATE_FORMATION_DANCERS', payload: { formationId: 'f1', dancers: moved } });
  select('f1');
  assert.match(note(), /^One（1 号）、2 号离镜头的远近没认准/, 'the dancer who was dragged into place is no longer named');
});

// 2026-12-24 盲审第三轮（2.3、4.4、3.12）：标题写「5 个队形、1 段过渡」，下一行又写「6 段过渡需要你确认」；
// 只差过渡的卡上徽标写「待确认」，正下面却写「队形已确认」。
// 盲审第十轮 4.2 又改：没人点过「正确」的队形不能写「已确认」（绿色），写「不用确认」，那句话也不说「队形已确认」。
test('the review page gives one count only, and the badge says which thing is waiting', () => {
  const base = project();
  const formations = [0, 5, 10].map((videoTime, index) => ({
    formationId: `f${index}`, name: `队形 ${index + 1} · 一排`, videoTime, dancers: [{ id: 1, x: 50, y: 50, name: 'One' }],
    isAIGenerated: true, needsReview: index === 2,
  }));
  const transitions = [
    { transitionId: 't01', fromFormationId: 'f0', toFormationId: 'f1', startTime: 0, endTime: 5, duration: 5, needsReview: true },
    { transitionId: 't12', fromFormationId: 'f1', toFormationId: 'f2', startTime: 5, endTime: 10, duration: 5, needsReview: true },
  ];
  const state = { ...base, choreography: { ...base.choreography, formations }, formationTransitions: transitions };
  const { render, select } = reviewHarness(state);
  const shown = text(render());
  assert.match(shown, /1 个队形、1 段过渡需要你确认/);
  assert.doesNotMatch(shown, /2 段过渡|在它走向的那个队形上一并确认/, 'no second line counting the transitions another way');
  assert.deepEqual([...find(render(), node => node.type === 'ReviewTransport').props.pendingMoves], ['f1'],
    'the time bar marks the transition that is counted, not the one confirmed together with its formation');
  select('f1');
  assert.match(text(render()), /过渡待确认[\s\S]*只剩从「队形 1 · 一排」走到这里的这段过渡要确认/, 'transition waiting: the badge says so');
  assert.doesNotMatch(text(render()), /已确认/, 'nobody has looked at this formation yet');
  select('f2');
  assert.doesNotMatch(text(render()), /过渡待确认/);
  assert.match(text(render()), /待确认/, 'a formation that still waits keeps the plain badge');
  select('f0');
  assert.match(text(render()), /不用确认/);
  assert.doesNotMatch(text(render()), /待确认|已确认/);

  // 新识别的结果同样只报一个数。
  const preview = { applicationStatus: 'preview', processedAt: '2026-11-12T00:00:00.000Z', expectedPeople: 1, frames: [],
    targetCoverage: { totalFrameCount: 30, usableFrameCount: 30 }, formations, formationTransitions: transitions,
    segments: formations.map((formation) => ({ linkedFormationId: formation.formationId, startTime: formation.videoTime, endTime: formation.videoTime + 3 })) };
  const fresh = text(reviewHarness({ ...base, analysisPreview: preview, reviewSource: 'preview' }).render());
  assert.match(fresh, /新识别的结果 · 还有 1 个队形、1 段过渡待确认/);
  assert.doesNotMatch(fresh, /2 段过渡/);
});

// 2026-12-24 盲审第二轮（3 位）：标题只数队形，确认完 5 个又冒出「1 段过渡需要你确认」；停在那张卡上，舞台是静止的，看不出这段过渡。
test('transition-only cards are counted from the start, say what is being asked, and offer a place to watch it', () => {
  const state = project();
  state.choreography.formations.push({ formationId: 'f2', name: 'Formation 2', videoTime: 10, dancers: [{ id: 1, x: 40, y: 40, name: 'One' }], isAIGenerated: true, needsReview: true });
  state.formationTransitions = [{ ...state.formationTransitions[0], startTime: 2 }];
  const h = harness(state);
  const component = h.load('src/components/workflow/ReviewStep.tsx').default;
  const opened = [];
  const props = { pendingApplication: false, onOpenSync: (tab, options) => { options.beforeOpen(); opened.push([tab, h.editor.currentTime]); },
    onConfirmFormationReview: formationId => h.dispatch({ type: 'CONFIRM_FORMATION_REVIEW', payload: formationId, target: { source: state.reviewSource } }),
    onConfirmTransitionReview: transitionId => h.dispatch({ type: 'CONFIRM_TRANSITION_REVIEW', payload: transitionId, target: { source: state.reviewSource } }) };
  const render = () => h.render(component, props);
  assert.match(text(render()), /1 个队形、1 段过渡需要你确认/, 'both kinds of work are announced up front');
  const sequence = h.load('src/components/workflow/reviewSequenceModel.ts').buildReviewSequence(state.choreography.formations, state.formationTransitions);
  find(render(), node => node.type === 'FormationReviewSequence').props.onSelect(sequence.find(item => item.id === 'f1'));
  assert.match(text(render()), /只剩从「队形 1」走到这里的这段过渡要确认。/);
  const link = find(render(), node => node.props?.accessibilityLabel === '跟视频看这段过渡');
  assert.ok(link, 'the static stage cannot show a route, so the card points to where it can be watched');
  link.props.onPress();
  assert.deepEqual(opened, [['sync', 2]], 'the video is parked at the start of that transition before the sync view opens');

  const pendingReviewWork = h.load('src/utils/reviewPending.ts').pendingReviewWork;
  assert.deepEqual(pendingReviewWork(state.choreography.formations, state.formationTransitions), { formations: 1, transitionsAlone: 1, cards: 2 });
  assert.deepEqual(pendingReviewWork(state.choreography.formations, [{ toFormationId: 'f2', needsReview: true }]), { formations: 1, transitionsAlone: 0, cards: 1 },
    'a transition into a pending formation is confirmed with it and is not counted twice');
  assert.deepEqual(pendingReviewWork(state.choreography.formations, [{ toFormationId: 'gone', needsReview: true }]), { formations: 1, transitionsAlone: 0, cards: 1 });
});

// 盲审第十轮 2.18：没有视频时那一页的页签叫「播放队形」，这里指过去的两处也这么叫。
test('a recognised piece whose video is gone points to the other page by the name it has there', () => {
  const shown = (videoInfo) => {
    const { h, select } = reviewHarness({ ...project(), videoInfo });
    select('f1');
    const tree = h.render(h.load('src/components/workflow/ReviewStep.tsx').default, { pendingApplication: false, onOpenSync() {} });
    const says = (label) => Boolean(find(tree, node => node.props?.accessibilityLabel === label));
    return ['跟视频看', '跟视频看这段过渡', '播放队形', '播放这段过渡'].filter(says);
  };
  assert.deepEqual(shown(project().videoInfo), ['跟视频看', '跟视频看这段过渡']);
  assert.deepEqual(shown(null), ['播放队形', '播放这段过渡']);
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
    segments: [], frames: [], sampleFps: 1 };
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
  test(`dancer count rejects non-integer or out-of-range value ${JSON.stringify(input)} rather than truncating it`, async () => {
    // 2026-12-04：真机上人数改到找完人以后才问；这里用模拟检测（先问人数），只看非法人数会不会被悄悄改掉。
    const previous = process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE;
    process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE = '1';
    try {
      const { h, hook } = countHarness({ mockDetection: true });
      const { parseExpectedPeople } = h.load('src/hooks/useAutoFormationAnalysis.ts');
      assert.equal(parseExpectedPeople(input), null);
      const pending = h.render(hook).run(h.state.videoInfo);
      const req = h.render(hook).peopleRequest;
      assert.ok(req);
      req.submit(Number(input));
      await tick();
      assert.ok(h.render(hook).peopleRequest, 'invalid value is ignored and keeps peopleRequest open');
      const naming = h.render(hook).anchorNaming;
      req.cancel();
      await pending;
      assert.equal(naming, null, 'Invalid count must not go on to naming with a silently changed person count');
      assert.deepEqual(h.prompts, []);
      assert.deepEqual(h.alerts, []);
      assert.equal(h.state.activeAnalysisRequestId, null);
    } finally {
      if (previous === undefined) delete process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE;
      else process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE = previous;
    }
  });
}

for (const [input, people] of [['3', 3], ['１２', 12], ['15', 15]]) test(`a valid dancer count ${JSON.stringify(input)} keeps the intended target count`, async () => {
  const previous = process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE;
  process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE = '1';
  try {
    const { h, hook } = countHarness({ mockDetection: true });
    const { parseExpectedPeople } = h.load('src/hooks/useAutoFormationAnalysis.ts');
    assert.equal(parseExpectedPeople(input), people);
    const pending = h.render(hook).run(h.state.videoInfo);
    const req = h.render(hook).peopleRequest;
    assert.ok(req);
    req.submit(people);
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

// Winter 2026-12-25「视频放完后还能接着加队形」。以前检查页把每一项的时刻压在视频长度以内：
// 翻到排在视频之后的队形，视频被拨到结尾，播放头落在前一个队形的时段里，页面又跳回前一个。
test('a formation placed after the video can be stepped to: the time goes there, and the video panel is told to play on to the end of the piece', () => {
  const state = project();
  state.formationTransitions = [];
  state.choreography = { ...state.choreography, formations: [...state.choreography.formations, {
    formationId: 'f2', name: 'After the video', videoTime: 26, startTime: 26, endTime: 30,
    dancers: [{ id: 1, x: 20, y: 50, name: 'One' }], isAIGenerated: false, isManuallyEdited: true, needsReview: false,
  }] };
  const { h, render } = reviewHarness(state);
  const transport = () => find(render(), node => node.type === 'ReviewTransport');
  assert.equal(transport().props.duration, 30, 'the bar covers the formation after the video (the video is 20 s long)');
  const panel = find(render(), node => node.type === 'VideoPanel');
  assert.equal(panel.props.timelineEnd, 30);
  assert.equal(panel.props.playsTail, true, 'the stage under the video follows the time, so playback goes on after the video');
  transport().props.onStep(1);
  render();
  transport().props.onStep(1);
  assert.equal(h.editor.currentTime, 26, 'used to be pulled back to 20, the end of the video');
  assert.match(text(render()), /After the video/);
});
