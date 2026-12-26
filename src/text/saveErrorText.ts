import { tx } from "../i18n/tx";
import { isOutOfSpace, readCaught, technicalInfo } from "./errorDetails";

/**
 * 保存失败时给用户看的话：先说修改还在，再说为什么没存上、现在能做什么。
 * 认得出是空间不够（网页是浏览器的存储上限，手机是磁盘满）就明说；其余附上技术原文便于排查。
 */
export function describeSaveError(caught: unknown): string {
  const error = readCaught(caught);
  if (isOutOfSpace(error)) {
    return tx("存储空间不够，最近的修改没有存上。修改还在，先别关 App：清出一些空间后再点重试；也可以用「⋯」里的「分享项目副本」留一份。");
  }
  return tx("最近的修改没有存到本机。修改还在，先别关 App：请再试一次；还是不行的话，用「⋯」里的「分享项目副本」留一份。{0}",
    technicalInfo(error.raw));
}
