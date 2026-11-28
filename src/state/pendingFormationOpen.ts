/**
 * 首页"手工创建 / 示例"进来时要直接打开的队形（审查 D-01）。
 * 首页只推一次 /editor，向导页挂载后取出这个 id 再进编辑页；这样不会同一拍连推两页，
 * 也不受首页失焦时作废请求号的影响。编辑页"返回复核"仍回到 /editor。
 */
let pending: string | null = null;

export function setPendingFormationOpen(formationId: string | null): void {
  pending = formationId;
}

export function takePendingFormationOpen(): string | null {
  const value = pending;
  pending = null;
  return value;
}
