import { StyleSheet, View } from "react-native";

import StudioEditor from "../src/screens/StudioEditor";

export default function EditorScreen() {
  return (
    <View style={styles.container}>
      <StudioEditor />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});
