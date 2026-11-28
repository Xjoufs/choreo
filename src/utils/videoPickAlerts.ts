/**
 * 选视频 / 重新关联视频没成功时统一弹框（设计稿 P-M7、H-11 及第七节 R-14、R-20）：
 * 首页导入、视频页选视频、复核页和同步页重新关联都用这一套，不再同时挂顶部红条。
 */
import { Alert, Linking } from "react-native";

import { tx } from "../i18n/tx";
import { confirmAsync } from "./confirm";

export type PickFailure =
  | { status: "permission_denied" }
  | { status: "unsupported" }
  | { status: "load_failed"; kind?: "copy-failed" | "load-failed" };

/** 弹框的文字（纯函数，方便测试）。 */
export function describePickFailure(result: PickFailure): { title: string; message: string; offersSettings: boolean } {
  if (result.status === "permission_denied") {
    return {
      title: tx("需要相册权限"),
      message: tx("请在“设置 → ChoreoStage → 照片”中允许读取视频。"),
      offersSettings: true,
    };
  }
  if (result.status === "unsupported") {
    return { title: tx("这里不能导入视频"), message: tx("请在 iPhone 或 iPad 上的 ChoreoStage 里选择视频。"), offersSettings: false };
  }
  return {
    title: tx("视频没能导入"),
    message: tx("请换一段视频再试。如果视频在 iCloud 里，请先在“照片”里下载到本机。"),
    offersSettings: false,
  };
}

/** 弹出对应的框；权限被拒时右边是"去设置"，直接打开系统设置。 */
export async function showPickFailure(result: PickFailure): Promise<void> {
  const copy = describePickFailure(result);
  if (copy.offersSettings) {
    const open = await confirmAsync({ title: copy.title, message: copy.message, cancelText: tx("取消"), confirmText: tx("去设置") });
    if (open) await Linking.openSettings().catch(() => undefined);
    return;
  }
  Alert.alert(copy.title, copy.message, [{ text: tx("好") }]);
}
