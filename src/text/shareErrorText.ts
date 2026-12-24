import { tx } from "../i18n/tx";
import { isOutOfSpace, readCaught, technicalInfo } from "./errorDetails";

/**
 * 分享 / 导出失败时给用户看的话（盲测 3.28：原来只有「错误 / 导出失败」）。
 * 每一句都先交代文件没有发出去、项目本身没受影响（分享只是另外写一份文件），认得出原因就说原因，再说现在能做什么；
 * 认不出原因时附上技术原文便于排查。
 */
export function describeShareError(caught: unknown): string {
  const error = readCaught(caught);
  if (isOutOfSpace(error)) {
    return tx("存储空间不够，要分享的那份文件写不出来。项目本身没有受影响。清出一些空间后再分享一次。");
  }
  // Expo 的 UnavailabilityError（这个平台没有这个功能）带 ERR_UNAVAILABLE。
  if (error.code === "ERR_UNAVAILABLE" || /is not available on|not supported/i.test(error.raw)) {
    return tx("这台设备或这个浏览器用不了分享，文件没有发出去。项目本身没有受影响。分享要在 iPhone 或 iPad 的 App 里用。");
  }
  // 网页的分享面板被关掉或被系统打断时抛 AbortError；手机上用户自己关面板不算失败，不会走到这里。
  if (error.name === "AbortError" || /cancell?ed|aborted/i.test(error.raw)) {
    return tx("这次分享被取消了，文件没有发出去。项目本身没有受影响；需要的话再分享一次。");
  }
  return tx("这次没有分享出去。项目本身没有受影响（分享只是另外写一份文件）。请再试一次；还是不行的话，把 App 关掉重新打开后再试。{0}",
    technicalInfo(error.raw));
}
