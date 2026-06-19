/**
 * T-056 — 手机队形查看器路由
 *
 * 通过 Expo Router 导航到 /formation-viewer 即可访问。
 * 只读模式，用于学生查看老师分享的队形谱。
 */
import { StyleSheet, View } from "react-native";

import FormationViewer from "../src/screens/FormationViewer";

export default function FormationViewerScreen() {
  return (
    <View style={styles.container}>
      <FormationViewer />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});
