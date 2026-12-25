/**
 * 用 ChoreoStage 打开别人发来的 .dance（微信、AirDrop、文件 App，设计稿 M-12、R-28）。
 *
 * - 冷启动带着文件、或运行中切回来带着文件：都先放进 pendingOpen 暂存槽。
 * - 正在分析（逐帧找人、点名、预检卡）时先问一句，再导入；导入成功后统一回到三步向导页看这个作品。
 * - 有没保存的改动时，导入本身会先问（useProjectFileActions 里的同一套守卫）。
 * 挂在根布局里，不画任何东西。
 */
import { router } from "expo-router";
import { useEffect, useRef } from "react";
import { Linking, Platform } from "react-native";

import { useProjectFileActions } from "../hooks/useProjectFileActions";
import { tx } from "../i18n/tx";
import { isAnalysisBusy } from "../state/analysisBusy";
import { peekPendingOpenUri, setPendingOpenUri, subscribePendingOpenUri, takePendingOpenUri } from "../state/pendingOpen";
import { setPendingWizardAction } from "../state/pendingFormationOpen";
import { confirmAsync } from "../utils/confirm";
import { isDanceFileUrl } from "../utils/danceFileUrl";

export { isDanceFileUrl };

export default function ExternalProjectOpener() {
  const actions = useProjectFileActions();
  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  useEffect(() => {
    if (Platform.OS === "web") return undefined;
    let active = true;
    void Linking.getInitialURL?.().then((url) => { if (active && isDanceFileUrl(url)) setPendingOpenUri(url); }).catch(() => undefined);
    const subscription = Linking.addEventListener?.("url", ({ url }) => { if (isDanceFileUrl(url)) setPendingOpenUri(url); });
    return () => { active = false; subscription?.remove?.(); };
  }, []);

  useEffect(() => {
    let running = false;
    // 同一个文件可能从两条路各来一次（native intent 和 Linking 事件）：几秒内同一个地址只打开一次。
    let last: { uri: string; at: number } | null = null;
    const consume = async () => {
      if (running) return;
      const uri = takePendingOpenUri();
      if (!uri) return;
      if (last && last.uri === uri && Date.now() - last.at < 5000) return;
      last = { uri, at: Date.now() };
      running = true;
      try {
        if (isAnalysisBusy() && !(await confirmAsync({
          title: tx("放弃当前识别并打开这个作品？"),
          message: tx("现在打开会中止识别。点完的每一次点名会留着，正在点的这一次不会。"),
          cancelText: tx("继续识别"),
          confirmText: tx("放弃并打开"),
          destructive: true,
        }))) { last = null; return; } // 选了继续分析：之后再开同一个文件照常打开（审查 D-03）
        if (await actionsRef.current.importProjectFromUri(uri)) {
          // 别的入口留下还没被取走的交代（比如「直接开始识别」）不该落到这个刚打开的作品上。
          setPendingWizardAction(null);
          router.dismissTo("/editor");
        }
      } finally {
        running = false;
        // 处理期间又来了文件（同一个文件从另一条路再来一次也算）：接着处理，不让它卡在暂存槽里（审查 D-03）。
        if (peekPendingOpenUri()) void consume();
      }
    };
    const unsubscribe = subscribePendingOpenUri((uri) => { if (uri) void consume(); });
    void consume();
    return unsubscribe;
  }, []);

  return null;
}
