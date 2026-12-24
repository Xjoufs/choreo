/**
 * 二选一确认框（设计稿 G1）。
 *
 * - 取消键在左，写"继续…"/"留下"；执行键在右，写具体动作。会丢掉用户已做进度的动作用 destructive（红色）。
 * - 一次只开一个：前一个没关之前，后来的请求排队；同一个问题正开着或已经在排队时再问，不另开一个，等同一个回答。
 * - 关闭后隔一拍（setTimeout 0）才交还结果，调用方 await 之后再弹下一个系统框不会被 iOS 吞掉。
 * - 网页上 Alert.alert 由 WebAlertHost 接管，行为一致。
 * - 不要在底部卡片（Modal）开着的时候调用：卡片里的二次确认在卡片内部切换视图。
 */
import { Alert } from "react-native";

import { tx } from "../i18n/tx";

export interface ConfirmOptions {
  title: string;
  message?: string;
  /** 右边执行键的文字，写具体动作（"放弃识别"），不写"确定"。 */
  confirmText: string;
  /** 左边取消键的文字，默认"取消"。 */
  cancelText?: string;
  /** 会丢掉用户已做进度时为 true，执行键标红。 */
  destructive?: boolean;
}

interface Pending {
  options: ConfirmOptions;
  resolvers: Array<(value: boolean) => void>;
}

const queue: Pending[] = [];
/** 正开着的那一个；没有为 null。 */
let showing: Pending | null = null;

function keyOf(options: ConfirmOptions): string {
  return `${options.title}\u0000${options.message ?? ""}\u0000${options.confirmText}`;
}

function showNext(): void {
  if (showing) return;
  const next = queue.shift();
  if (!next) return;
  showing = next;
  let done = false;
  const finish = (value: boolean) => {
    if (done) return;
    done = true;
    // 让系统框的关闭动画先走完，再交还结果、再开下一个。
    setTimeout(() => {
      showing = null;
      for (const resolve of next.resolvers) resolve(value);
      showNext();
    }, 0);
  };
  const { title, message, confirmText, cancelText, destructive } = next.options;
  Alert.alert(title, message, [
    { text: cancelText ?? tx("取消"), style: "cancel", onPress: () => finish(false) },
    { text: confirmText, style: destructive ? "destructive" : "default", onPress: () => finish(true) },
  ], { cancelable: true, onDismiss: () => finish(false) });
}

export function confirmAsync(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const key = keyOf(options);
    // 正开着的那一个也算：它一显示就已经不在队列里，以前只查队列，系统框弹出来之前连点两下，
    // 第一个答完后面又冒出一个一模一样的，要再点一次才消失（2026-12 盲审 2.9）。
    const same = [showing, ...queue].find((item) => item !== null && keyOf(item.options) === key);
    if (same) {
      same.resolvers.push(resolve);
      return;
    }
    queue.push({ options, resolvers: [resolve] });
    showNext();
  });
}

/** 只给测试用：清空排队状态。 */
export function resetConfirmQueueForTests(): void {
  queue.length = 0;
  showing = null;
}
