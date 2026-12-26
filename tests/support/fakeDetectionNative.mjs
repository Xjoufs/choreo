// 假的原生检测模块：4 个人各站一道、整段视频不动。配真实的 useAutoFormationAnalysis 跑完整的一次识别用。

export const LANES = [300, 700, 1100, 1500];

/**
 * hold：逐帧找人挂着不返回，直到测试调用 native.release()。
 * 挂着的检测要在测试结束时放掉（t.after(() => native.release?.())），hook 读进度的定时器才会停。
 */
export function fakeDetectionNative({ duration = 45, hold = false } = {}) {
  const width = 3 + 3 * 136;
  const words = new Uint16Array(width * LANES.length);
  LANES.forEach((_x, person) => {
    words.set([1, 1, 1], person * width);
    for (let region = 0; region < 3; region += 1) {
      words[person * width + 3 + region * 136 + 8 + person * 20 + region] = 52428;
      words[person * width + 3 + region * 136 + person] = 13107;
    }
  });
  const frames = [];
  for (let step = 0; step < duration * 10; step += 1) {
    frames.push({ t: step / 10, d: LANES.map((x, person) => [x - 60, 300, x + 60, 700, 0.9, x, 700, person]) });
  }
  const response = {
    engine: "coreml", platform: "ios", model: "pose-960-coreml", detectionFps: 10, durationSeconds: duration,
    imageSize: { width: 1920, height: 1080 }, frames,
    descriptors: Buffer.from(new Uint8Array(words.buffer)).toString("base64"), descriptorRowWidth: width,
  };
  const native = {
    release: null, cancelCalls: 0, detectCalls: 0,
    detectVideo: () => {
      native.detectCalls += 1;
      return hold ? new Promise((resolve) => { native.release = () => resolve(response); }) : Promise.resolve(response);
    },
    extractVideoFrame: async ({ time }) => ({ uri: `file:///anchor-${time}.jpg`, timestamp: time, imageSize: { width: 1920, height: 1080 } }),
    getDetectionProgress: () => ({ processed: 5, expected: 10, running: true }),
    cancelDetection() { native.cancelCalls += 1; }, setIdleTimerDisabled() {},
  };
  return native;
}
