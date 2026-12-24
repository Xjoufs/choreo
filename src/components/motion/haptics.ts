import { Platform } from "react-native";
import * as Haptics from "expo-haptics";

/**
 * 触感只在「眼睛不在手指上」时用：编号落到人身上、磁吸到网格、对调成功、不能再往前。
 * 普通按钮不震。网页上什么都不做；设备不支持时静默。
 */
const run = (play: () => Promise<unknown>) => {
  if (Platform.OS === "web") return;
  try { void play().catch(() => undefined); } catch { /* 没有触感硬件 */ }
};

/** 选中、落位、换档。 */
export const hapticSelect = () => run(() => Haptics.selectionAsync());
/** 一件事做成了：确认、对调完成、全部检查完。 */
export const hapticSuccess = () => run(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success));
