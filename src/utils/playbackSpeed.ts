/**
 * 全 App 一套播放速度（设计稿 M-09 及第七节 R-18、R-23）：视频控制栏、复核页、同步页都是同一个循环键。
 * 循环顺序先慢放（复核看串号要慢放），再快放（长舞通看）。
 */
import { tx } from "../i18n/tx";

export const PLAYBACK_SPEED_CYCLE = [1, 0.5, 0.25, 1.5, 2] as const;

/** 点一下之后的速度；当前值不在档位里时回到 1×。 */
export function nextPlaybackSpeed(current: number): number {
  const index = PLAYBACK_SPEED_CYCLE.findIndex((speed) => Math.abs(speed - current) < 0.001);
  return index < 0 ? 1 : PLAYBACK_SPEED_CYCLE[(index + 1) % PLAYBACK_SPEED_CYCLE.length];
}

/** 按钮上的字，例如 "0.5×"。 */
export function playbackSpeedText(speed: number): string {
  return `${speed}×`;
}

/** 读屏念的字。 */
export function playbackSpeedLabel(speed: number): string {
  return tx("播放速度 {0} 倍", speed);
}
