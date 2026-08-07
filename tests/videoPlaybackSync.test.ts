import { getExternalSeekTarget } from "../src/components/video/playbackSync";

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

assertEqual(
  getExternalSeekTarget(10, 120),
  10,
  "seeking backward after playback reaches the end updates the native player",
);
assertEqual(
  getExternalSeekTarget(0, 120),
  0,
  "end to seek to play restarts from the beginning",
);
assertEqual(
  getExternalSeekTarget(30, 0),
  30,
  "switching the video URI resynchronizes the replacement player",
);
assertEqual(
  getExternalSeekTarget(10.5, 10),
  null,
  "small native time-update drift does not create a feedback seek",
);
assertEqual(
  getExternalSeekTarget(Number.NaN, 10),
  null,
  "non-finite external playback positions are ignored",
);
