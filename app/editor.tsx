import { StyleSheet, View } from "react-native";

import GuidedProjectEditor from "../src/screens/GuidedProjectEditor";

export default function EditorScreen() {
  return (
    <View style={styles.container}>
      <GuidedProjectEditor />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});
