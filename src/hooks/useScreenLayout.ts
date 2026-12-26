import { useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { workspaceLayout, type ScreenLayout } from "../utils/screenLayout";

/** 当前窗口该用哪种排法（见 screenLayout）；旋转或调整分屏时会重新渲染。 */
export function useScreenLayout(): ScreenLayout & { compactSplit: boolean } {
  const { width, height } = useWindowDimensions();
  return workspaceLayout(width, height, useSafeAreaInsets());
}
