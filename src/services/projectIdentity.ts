/** 新项目的编号、创建时间和默认标题（新建、恢复、示例另存副本都从这里取）。 */
export const DEFAULT_PROJECT_TITLE = "未命名编舞";
/** 没起过名的作品：第一支叫「未命名编舞」，之后的带号「未命名编舞 2」（见 nextProjectTitle）。displayNames.displayProjectTitle 认同一个样子。 */
const DEFAULT_TITLE_PATTERN = new RegExp(`^${DEFAULT_PROJECT_TITLE}(?: ([1-9]\\d*))?$`);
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
  return DEFAULT_TITLE_PATTERN.test(title);
}

/**
 * 新建的作品叫什么。已经存着的里面有「未命名编舞」就接着往后数：以前每支都叫一样的名字，首页和删除时分不清
 * （盲审第九轮 1.19 / 3.27 / 4.51）。取最大的号加一，不补中间删掉的号：刚删掉的 2 又冒出来一支 2，像是没删掉。
 */
export function nextProjectTitle(savedTitles: readonly string[]): string {
  const numbers = savedTitles.flatMap((title) => {
    const auto = DEFAULT_TITLE_PATTERN.exec(title);
    return auto ? [Number(auto[1] ?? 1)] : [];
  });
  return numbers.length === 0 ? DEFAULT_PROJECT_TITLE : `${DEFAULT_PROJECT_TITLE} ${Math.max(...numbers) + 1}`;
}
