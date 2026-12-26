/**
 * 界面文字的翻译入口：源码里写中文原文，tx("中文原文") 在英文界面下换成 en.ts 里对应的英文，
 * 没有对应就原样返回中文（宁可露出一句中文，也不要空白或报错）。
 *
 * 带变量的句子写成位置占位：tx("已删除“{0}”", name)。英文里可以调换占位的顺序。
 * 英文的单复数写成 {0|单数的写法|复数的写法}：按第 0 个值是不是 1 选一种，只出文字、不出数字，
 * 例如 "{0} {0|formation needs|formations need} your confirmation"（盲审第四轮 1.18：「1 transitions」）。
 * 当前语言由 LanguageProvider 设置；语言一变，根布局会整体重建界面，所以这里不需要订阅。
 */
import { EN } from "./en";

export type TxLocale = "zh" | "en";

let current: TxLocale = "zh";

export function setTxLocale(locale: TxLocale): void {
  current = locale;
}

export function getTxLocale(): TxLocale {
  return current;
}

/**
 * 原文里占位后面接着汉字的空格是给数字和字母留的（「队形 3 跟着改到」）。换进来的以汉字结尾时去掉它，前面那个空格也一样：
 * 自己起的名字以前写成「副歌 跟着改到」（盲审第十轮复查）。只有前面有空格的不动：「只看 2 号 小明」「打开项目 未命名编舞」是特意隔开的。
 */
function withoutGapsAfterHan(zh: string, values: ReadonlyArray<string | number>): string {
  const han = /[\u4e00-\u9fff]/;
  return zh.replace(/( ?)\{(\d+)\} (?=[\u4e00-\u9fff])/g, (whole, lead, index) => {
    const value = String(values[Number(index)] ?? "");
    return han.test(value.slice(-1)) ? `${han.test(value[0]) ? "" : lead}{${index}}` : whole;
  });
}

export function tx(zh: string, ...values: Array<string | number>): string {
  const template = current === "en" ? EN[zh] ?? zh : withoutGapsAfterHan(zh, values);
  if (values.length === 0) return template;
  return template.replace(/\{(\d+)(?:\|([^|{}]*)\|([^{}]*))?\}/g, (whole, index, one, other) => {
    const value = values[Number(index)];
    if (value === undefined) return whole;
    return one === undefined ? String(value) : Number(value) === 1 ? one : other;
  });
}

/**
 * 并列的几个编号或名字（「2、4」「1、2、5」）：中文用顿号，英文用逗号加空格。
 * 盲测 2.12：句子各自 join("、")，英文界面里就露出「No. 2、3 to the front row」；分隔只写在这一处。
 */
export function txList(items: ReadonlyArray<string | number>): string {
  return items.join(tx("、"));
}

/**
 * 模块顶层的常量用这个标记原文：原样返回中文，真正显示时再 tx(常量)。
 * 模块加载时语言还没定，在顶层直接 tx(...) 会永远得到中文；标记只是让覆盖检查认得这句原文。
 */
export function txMark<T extends string>(zh: T): T {
  return zh;
}
