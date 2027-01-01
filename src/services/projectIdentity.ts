/** 新项目的编号、创建时间和默认标题（新建、恢复、示例另存副本都从这里取）。 */
export const DEFAULT_PROJECT_TITLE = "未命名编舞";
/** 旧稿保留原名和原有的英文显示（displayProjectTitle）。 */
const LEGACY_TITLE_PATTERN = new RegExp(`^${DEFAULT_PROJECT_TITLE}(?: ([1-9]\\d*))?$`);
const DATED_TITLE_PATTERN = /^(\d{4}-\d{2}-\d{2}) ([1-9]\d*)$/;
export const DEMO_PROJECT_TITLE = "群舞队形练习";
export const DEMO_COPY_TITLE = "群舞队形练习（副本）";

export function createLocalProjectIdentity() {
  return {
    projectId: `proj_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
    projectCreatedAt: new Date().toISOString(),
  };
}

/** 这个名字是不是自动起的（带号的也算）：用户自己起过名字的才算「改过名」。 */
export function isDefaultProjectTitle(title: string): boolean {
  if (LEGACY_TITLE_PATTERN.test(title)) return true;
  const match = DATED_TITLE_PATTERN.exec(title);
  if (!match || !Number.isSafeInteger(Number(match[2]))) return false;
  // 不把用户自己写的无效日期当作没起名，避免空白作品被跳过保存。
  const date = new Date(match[1] + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === match[1];
}

/** 用本地日历日期，不含视频文件名。沿用当天最大序号往后排，不补中间删掉的号。 */
export function nextProjectTitle(savedTitles: readonly string[], now = new Date()): string {
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(n => String(n).padStart(2, "0")).join("-");
  let next = 1;
  for (const title of savedTitles) {
    const match = DATED_TITLE_PATTERN.exec(title);
    if (match?.[1] !== date) continue;
    const following = Number(match[2]) + 1;
    if (Number.isSafeInteger(following)) next = Math.max(next, following);
  }
  return `${date} ${next}`;
}
