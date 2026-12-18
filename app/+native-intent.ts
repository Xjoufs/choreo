/**
 * 系统交给 App 的链接先经过这里（expo-router 的 native intent）。
 *
 * 从微信、AirDrop、文件 App 用 ChoreoStage 打开 .dance 时，系统给的是一个文件地址。不拦的话，
 * expo-router 会把它当成页面路径，跳到"找不到页面"（审查 C-04）。这里把它放进暂存槽，交给根布局里的
 * ExternalProjectOpener 去导入；冷启动时落在首页，运行中打开时留在当前页。别的链接照常处理。
 */
import { isDanceFileUrl } from "../src/utils/danceFileUrl";
import { setPendingOpenUri } from "../src/state/pendingOpen";

export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string | null {
  try {
    if (isDanceFileUrl(path)) {
      setPendingOpenUri(path);
      return initial ? "/" : null;
    }
  } catch {
    // 这里抛错会让 App 闪退：出了问题就当普通链接处理。
  }
  return path;
}
