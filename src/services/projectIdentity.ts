/** 新项目的编号、创建时间和默认标题（新建、恢复、示例另存副本都从这里取）。 */
export const DEFAULT_PROJECT_TITLE = "未命名编舞";
export const DEMO_PROJECT_TITLE = "群舞队形练习";
export const DEMO_COPY_TITLE = "群舞队形练习（副本）";

export function createLocalProjectIdentity() {
  return {
    projectId: `proj_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
    projectCreatedAt: new Date().toISOString(),
  };
}
