import { useWindowDimensions } from "react-native";

import { screenLayout, type ScreenLayout } from "../utils/screenLayout";

/** 当前窗口该用哪种排法（见 screenLayout）；旋转或调整分屏时会重新渲染。 */
export function useScreenLayout(): ScreenLayout {
  const { width, height } = useWindowDimensions();
  return screenLayout(width, height);
}
