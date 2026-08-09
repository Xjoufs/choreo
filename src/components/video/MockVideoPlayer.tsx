import { StyleSheet, Text, View } from "react-native";

export default function MockVideoPlayer() {
  return (
    <View style={styles.container}>
      <Text style={styles.prompt}>请导入视频</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#1a1c1e",
  },
  prompt: {
    color: "#888888",
    fontSize: 16,
    fontWeight: "600",
  },
});
