/**
 * 三条缓动曲线（纯函数，可直接传给 Animated 的 easing）。
 * 出现：先快后慢，东西很快到位；收起：先慢后快，利落离开；挪位置：两头都缓。
 */
export const easeEnter = (t: number): number => 1 - (1 - t) ** 3;
export const easeExit = (t: number): number => t ** 2;
export const easeMove = (t: number): number => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
