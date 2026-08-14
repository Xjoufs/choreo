import { Feather } from "@expo/vector-icons";
import { useEffect, useMemo, useRef } from "react";
import {
  FlatList,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";

import { STUDIO_COLORS, STUDIO_RADIUS, STUDIO_SPACE } from "../../constants/theme";
import type { Formation } from "../../types/formation";
import type { FormationTransition } from "../../types/nativePose";
import FormationViewerStage from "../FormationViewerStage";
import {
  buildReviewSequence,
  type ReviewSequenceItem,
} from "./reviewSequenceModel";

export { buildReviewSequence, type ReviewSequenceItem } from "./reviewSequenceModel";

interface FormationReviewSequenceProps {
  formations: Formation[];
  transitions: FormationTransition[];
  videoDuration?: number;
  selectedItemId: string | null;
  onSelect: (item: ReviewSequenceItem) => void;
}

export default function FormationReviewSequence({
  formations,
  transitions,
  videoDuration,
  selectedItemId,
  onSelect,
}: FormationReviewSequenceProps) {
  const { width } = useWindowDimensions();
  const sequence = useMemo(
    () => buildReviewSequence(formations, transitions, videoDuration),
    [formations, transitions, videoDuration],
  );
  const names = useMemo(
    () => new Map(formations.map((formation) => [formation.formationId, formation.name])),
    [formations],
  );
  const listRef = useRef<FlatList<ReviewSequenceItem>>(null);
  const railRef = useRef<FlatList<ReviewSequenceItem>>(null);
  const webScrollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cardWidth = Math.min(Math.max(260, width - 48), 720);
  const interval = cardWidth + STUDIO_SPACE.sm;
  const selectedIndex = Math.max(0, sequence.findIndex((item) => item.id === selectedItemId));

  useEffect(() => {
    if (sequence.length === 0) return;
    listRef.current?.scrollToIndex({ index: selectedIndex, animated: true });
    railRef.current?.scrollToIndex({ index: selectedIndex, animated: true, viewPosition: 0.5 });
  }, [selectedIndex, sequence.length]);

  useEffect(() => () => {
    if (webScrollTimeoutRef.current) clearTimeout(webScrollTimeoutRef.current);
  }, []);

  if (sequence.length === 0) return null;

  const selectIndex = (index: number) => {
    const item = sequence[index];
    if (item) onSelect(item);
  };
  const handleMomentumScrollEnd = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const index = Math.max(0, Math.min(
      sequence.length - 1,
      Math.round(event.nativeEvent.contentOffset.x / interval),
    ));
    selectIndex(index);
  };
  const handleWebScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (Platform.OS !== "web") return;
    const offset = event.nativeEvent.contentOffset.x;
    if (webScrollTimeoutRef.current) clearTimeout(webScrollTimeoutRef.current);
    webScrollTimeoutRef.current = setTimeout(() => {
      const index = Math.max(0, Math.min(
        sequence.length - 1,
        Math.round(offset / interval),
      ));
      selectIndex(index);
    }, 160);
  };

  return (
    <View style={styles.container}>
      <FlatList
        ref={listRef}
        horizontal
        data={sequence}
        keyExtractor={(item) => `${item.type}-${item.id}`}
        showsHorizontalScrollIndicator={false}
        snapToInterval={interval}
        snapToAlignment="start"
        decelerationRate="fast"
        contentContainerStyle={styles.pages}
        ItemSeparatorComponent={() => <View style={styles.pageGap} />}
        getItemLayout={(_data, index) => ({ length: interval, offset: interval * index, index })}
        onScroll={handleWebScroll}
        scrollEventThrottle={16}
        onMomentumScrollEnd={handleMomentumScrollEnd}
        renderItem={({ item }) => (
          <View style={[styles.page, { width: cardWidth }]}>
            {item.type === "formation" ? (
              <>
                <View style={styles.pageHeading}>
                  <Text style={styles.pageTitle}>{item.formation.name}</Text>
                  <Text style={styles.pageTime}>{formatTime(item.time)}</Text>
                </View>
                <FormationViewerStage dancers={item.formation.dancers} />
              </>
            ) : (
              <View style={styles.transitionPage}>
                <Feather name="arrow-right" size={24} color={STUDIO_COLORS.warning} />
                <Text style={styles.transitionTitle}>
                  {names.get(item.transition.fromFormationId) ?? "上一队形"}
                  {" → "}
                  {names.get(item.transition.toFormationId) ?? "下一队形"}
                </Text>
                <Text style={styles.transitionTime}>
                  {formatRange(item.transition.startTime, item.transition.endTime)}
                </Text>
              </View>
            )}
          </View>
        )}
      />

      <View style={styles.navigation}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="上一个队形或过渡"
          accessibilityState={{ disabled: selectedIndex === 0 }}
          disabled={selectedIndex === 0}
          style={[styles.navButton, selectedIndex === 0 && styles.disabled]}
          onPress={() => selectIndex(selectedIndex - 1)}
        >
          <Feather name="chevron-left" size={20} color={STUDIO_COLORS.text} />
        </Pressable>
        <Text style={styles.position}>{selectedIndex + 1} / {sequence.length}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="下一个队形或过渡"
          accessibilityState={{ disabled: selectedIndex === sequence.length - 1 }}
          disabled={selectedIndex === sequence.length - 1}
          style={[styles.navButton, selectedIndex === sequence.length - 1 && styles.disabled]}
          onPress={() => selectIndex(selectedIndex + 1)}
        >
          <Feather name="chevron-right" size={20} color={STUDIO_COLORS.text} />
        </Pressable>
      </View>

      <FlatList
        ref={railRef}
        horizontal
        data={sequence}
        keyExtractor={(item) => `rail-${item.type}-${item.id}`}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.rail}
        getItemLayout={(_data, index) => ({ length: 72, offset: 72 * index, index })}
        renderItem={({ item, index }) => (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: item.id === selectedItemId }}
            style={[styles.railItem, item.id === selectedItemId && styles.railItemSelected]}
            onPress={() => selectIndex(index)}
          >
            <Text style={styles.railText} numberOfLines={1}>
              {item.type === "formation" ? item.formation.name : "过渡"}
            </Text>
          </Pressable>
        )}
      />
    </View>
  );
}

function safeFinite(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

function formatTime(seconds: number): string {
  const minutes = Math.floor(Math.max(0, seconds) / 60);
  const remainder = Math.floor(Math.max(0, seconds) % 60);
  return `${minutes}:${String(remainder).padStart(2, "0")}`;
}

function formatRange(startTime: number, endTime: number): string {
  return `${formatTime(safeFinite(startTime))}–${formatTime(safeFinite(endTime))}`;
}

const styles = StyleSheet.create({
  container: { gap: STUDIO_SPACE.sm },
  pages: { paddingHorizontal: STUDIO_SPACE.md },
  pageGap: { width: STUDIO_SPACE.sm },
  page: {
    gap: STUDIO_SPACE.sm,
    padding: STUDIO_SPACE.sm,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.card,
    backgroundColor: STUDIO_COLORS.surface,
  },
  pageHeading: { flexDirection: "row", justifyContent: "space-between", gap: STUDIO_SPACE.sm },
  pageTitle: { flex: 1, color: STUDIO_COLORS.text, fontSize: 15, fontWeight: "800" },
  pageTime: { color: STUDIO_COLORS.muted, fontSize: 12, fontWeight: "700" },
  transitionPage: {
    minHeight: 180,
    alignItems: "center",
    justifyContent: "center",
    gap: STUDIO_SPACE.sm,
  },
  transitionTitle: { color: STUDIO_COLORS.text, fontSize: 16, fontWeight: "800", textAlign: "center" },
  transitionTime: { color: STUDIO_COLORS.muted, fontSize: 13, fontWeight: "700" },
  navigation: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: STUDIO_SPACE.md,
  },
  navButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.raised,
  },
  disabled: { opacity: 0.3 },
  position: { color: STUDIO_COLORS.muted, fontSize: 12, fontWeight: "800" },
  rail: { gap: STUDIO_SPACE.xs, paddingHorizontal: STUDIO_SPACE.md },
  railItem: {
    width: 64,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: STUDIO_SPACE.xs,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.surface,
  },
  railItemSelected: { borderColor: STUDIO_COLORS.accent },
  railText: { color: STUDIO_COLORS.text, fontSize: 10, fontWeight: "700" },
});
