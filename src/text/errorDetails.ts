import { tx } from "../i18n/tx";

/** 抛出来的东西里读得到的：错误类名、错误码、技术原文。Error、字符串、带 message 的对象都认。 */
interface CaughtDetails {
  name: string;
  code: string;
  raw: string;
}

export function readCaught(caught: unknown): CaughtDetails {
  const field = (key: "name" | "code" | "message"): string => {
    const value = (caught as Record<string, unknown> | null | undefined)?.[key];
    return typeof value === "string" ? value : "";
  };
  return { name: field("name"), code: field("code"), raw: typeof caught === "string" ? caught : field("message") };
}

/** 认得出是空间不够：网页是浏览器的存储上限，手机是磁盘满。保存和分享都靠这一处认。 */
export function isOutOfSpace(caught: Pick<CaughtDetails, "name" | "raw">): boolean {
  return /quota/i.test(caught.name) ||
    /quota|no space|out of space|disk (is )?full|database or disk is full|SQLITE_FULL|ENOSPC/i.test(caught.raw);
}

/** 附在句子最后的技术原文，便于排查；没有原文就什么都不加。 */
export function technicalInfo(raw: string): string {
  return raw ? tx("（技术信息：{0}）", raw.slice(0, 160)) : "";
}
