import { useState } from "react";
import { Image, Pressable, StyleSheet, Text, View, type GestureResponderEvent, type LayoutChangeEvent } from "react-native";

import { STUDIO_COLORS, STUDIO_RADIUS, STUDIO_SPACE } from "../../constants/theme";
import type { NativePoseBBox, NativePosePoint } from "../../types/nativePose";

export interface AnchorFrameProps {
  imageUri: string | null;
  imageSize: { width: number; height: number };
  boxes: NativePoseBBox[];
  points: Array<NativePosePoint | null | undefined>;
  /** 给了就可以点；不给是只读的对照图。 */
  onPoint?: (point: NativePosePoint) => void;
  accessibilityLabel: string;
}

/** 把点击位置换成画面内的归一化坐标；点在画面外返回 null。 */
export function locateAnchorPoint(
  locationX: number,
  locationY: number,
  layout: { width: number; height: number },
): NativePosePoint | null {
  if (!(layout.width > 0) || !(layout.height > 0)) return null;
  const x = locationX / layout.width;
  const y = locationY / layout.height;
  return [x, y].every((value) => Number.isFinite(value) && value >= 0 && value <= 1) ? { x, y } : null;
}

/** 点落在哪个人的框里（落在多个框里取最小的那个）；不在任何框里返回 null。 */
export function boxForPoint(boxes: NativePoseBBox[], point: NativePosePoint): NativePoseBBox | null {
  let best: NativePoseBBox | null = null;
  for (const box of boxes) {
    if (point.x < box.x1 || point.x > box.x2 || point.y < box.y1 || point.y > box.y2) continue;
    if (!best || (box.x2 - box.x1) * (box.y2 - box.y1) < (best.x2 - best.x1) * (best.y2 - best.y1)) best = box;
  }
  return best;
}

/**
 * 编号标签贴在哪：点在某个人的框里时，贴在这个人头顶上方（不挡脸和衣服）；否则贴在点的位置。
 * 返回归一化坐标，above 表示标签整体在这个点的上方。
 */
export function markerAnchor(boxes: NativePoseBBox[], point: NativePosePoint): { x: number; y: number; above: boolean } {
  const box = boxForPoint(boxes, point);
  return box ? { x: (box.x1 + box.x2) / 2, y: box.y1, above: true } : { x: point.x, y: point.y, above: false };
}

/**
 * 把画面裁到某个人身上需要的图片尺寸与偏移：按框高把人放满裁剪框，保持画面比例，左右以框中心对齐。
 */
export function cropLayout(
  box: NativePoseBBox,
  imageSize: { width: number; height: number },
  cropHeight: number,
): { cropWidth: number; imageWidth: number; imageHeight: number; left: number; top: number } | null {
  const boxHeight = box.y2 - box.y1;
  const boxWidth = box.x2 - box.x1;
  if (!(boxHeight > 0) || !(boxWidth > 0) || !(imageSize.width > 0) || !(imageSize.height > 0)) return null;
  const imageHeight = cropHeight / boxHeight;
  const imageWidth = imageHeight * (imageSize.width / imageSize.height);
  const cropWidth = Math.max(36, Math.min(96, boxWidth * imageWidth));
  return {
    cropWidth, imageWidth, imageHeight,
    left: cropWidth / 2 - ((box.x1 + box.x2) / 2) * imageWidth,
    top: -box.y1 * imageHeight,
  };
}

const CROP_HEIGHT = 120;

/**
 * 第一次点名时每个编号对应的人：一人一张裁出来的小图，编号写在图的下面，不挡人。
 * 后两次点名时对照着认人；当前要点的编号会高亮。
 */
export function DancerCrops({ reference, activeDancer, onSelect }: {
  reference: { imageUri: string | null; imageSize: { width: number; height: number };
    boxes: NativePoseBBox[]; points: Array<NativePosePoint | null | undefined> };
  activeDancer?: number;
  onSelect?: (dancer: number) => void;
}) {
  return (
    <View style={styles.crops}>
      {reference.points.map((point, index) => {
        const dancer = index + 1;
        const box = point ? boxForPoint(reference.boxes, point) : null;
        const layout = box ? cropLayout(box, reference.imageSize, CROP_HEIGHT) : null;
        return (
          <Pressable key={dancer} accessibilityRole="button"
            accessibilityLabel={`${dancer} 号第一次的样子${point ? "" : "（第一次没看见）"}，点一下现在标 ${dancer} 号`}
            onPress={() => onSelect?.(dancer)}
            style={[styles.crop, dancer === activeDancer && styles.cropActive]}>
            <View style={[styles.cropImage, { width: layout?.cropWidth ?? 48, height: CROP_HEIGHT }]}>
              {layout && reference.imageUri ? (
                <Image source={{ uri: reference.imageUri }} resizeMode="stretch"
                  style={{ position: "absolute", width: layout.imageWidth, height: layout.imageHeight, left: layout.left, top: layout.top }} />
              ) : (
                <Text style={styles.cropMissing}>{point ? "?" : "×"}</Text>
              )}
            </View>
            <Text style={styles.cropNumber}>{dancer}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** 一个点名时刻的画面：底图是被检测的那一帧，叠检测框（提示）和已点的编号。 */
export function AnchorFrame({ imageUri, imageSize, boxes, points, onPoint, accessibilityLabel }: AnchorFrameProps) {
  const [layout, setLayout] = useState({ width: 0, height: 0 });
  const aspectRatio = imageSize.width > 0 && imageSize.height > 0 ? imageSize.width / imageSize.height : 16 / 9;
  const handlePress = (event: GestureResponderEvent) => {
    const point = locateAnchorPoint(event.nativeEvent.locationX, event.nativeEvent.locationY, layout);
    if (point) onPoint?.(point);
  };
  const handleLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setLayout({ width, height });
  };
  return (
    <View style={[styles.frame, { aspectRatio }]} onLayout={handleLayout}>
      {imageUri ? (
        <Image source={{ uri: imageUri }} style={StyleSheet.absoluteFill} resizeMode="stretch" />
      ) : null}
      {boxes.map((box, index) => (
        <View
          key={`box-${index}`}
          pointerEvents="none"
          style={[styles.box, {
            left: `${box.x1 * 100}%`, top: `${box.y1 * 100}%`,
            width: `${Math.max(0, box.x2 - box.x1) * 100}%`, height: `${Math.max(0, box.y2 - box.y1) * 100}%`,
          }]}
        />
      ))}
      {points.map((point, index) => {
        if (!point) return null;
        const anchor = markerAnchor(boxes, point);
        return (
          <View
            key={`point-${index}`}
            pointerEvents="none"
            style={[styles.marker, anchor.above && styles.markerAbove,
              { left: `${anchor.x * 100}%`, top: `${anchor.y * 100}%` }]}
          >
            <Text style={styles.markerText}>{index + 1}</Text>
          </View>
        );
      })}
      {onPoint ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={accessibilityLabel}
          style={StyleSheet.absoluteFill}
          onPress={handlePress}
        />
      ) : null}
    </View>
  );
}

export interface AnchorNamingPanelProps {
  naming: {
    expectedPeople: number;
    anchorIndex: number;
    anchorCount: number;
    time: number;
    imageUri: string | null;
    imageSize: { width: number; height: number };
    boxes: NativePoseBBox[];
    /** 按编号存放：点 = 已点，null = 看不见，undefined = 还没标。 */
    points: Array<NativePosePoint | null | undefined>;
    /** 现在要标的编号；缺省为第一个还没标的。 */
    activeDancer?: number;
    /** 第一次点名时应用已按从左到右编好了号。 */
    autoNumbered?: boolean;
    /** 每个编号的点有没有问题（没问题为 null）。 */
    problems?: Array<string | null>;
    hints: string[];
    canChangeMoment?: boolean;
    reference: { imageUri: string | null; imageSize: { width: number; height: number };
      boxes: NativePoseBBox[]; points: Array<NativePosePoint | null | undefined> } | null;
  };
  /** 选择现在要标几号。 */
  onSelectDancer?: (dancer: number) => void;
  onPoint: (point: NativePosePoint) => void;
  onUndo: () => void;
  onSkip: () => void;
  onChangeMoment?: () => void;
  /** 清空自动编好的号，自己点。 */
  onClear?: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}

export default function AnchorNamingPanel({ naming, onSelectDancer, onPoint, onUndo, onSkip, onChangeMoment, onClear, onConfirm, onCancel }: AnchorNamingPanelProps) {
  const numbers = Array.from({ length: naming.expectedPeople }, (_, index) => index + 1);
  const done = numbers.filter((id) => naming.points[id - 1] !== undefined).length;
  const complete = done === naming.expectedPeople;
  const firstUnmarked = numbers.find((id) => naming.points[id - 1] === undefined) ?? naming.expectedPeople;
  const nextNumber = naming.activeDancer ?? firstUnmarked;
  const last = naming.anchorIndex + 1 === naming.anchorCount;
  const hasProblem = (naming.problems ?? []).some((problem) => problem !== null);
  return (
    <View style={styles.container}>
      <Text style={styles.title}>点出每位舞者（第 {naming.anchorIndex + 1}/{naming.anchorCount} 次）</Text>
      <Text style={styles.text}>
        {naming.anchorIndex === 0 && naming.autoNumbered
          ? "已按从左到右编好号。编号只是角色代号，不用和真人对应，直接点「下一个时刻」就行；想换某人的编号，先选编号，再点这个人。"
          : naming.anchorIndex === 0
          ? "应用选了画面清楚的时刻。先选编号，再点这个人的身体中间；可以从任意编号开始，点错了选回那个编号重点。"
          : "按第一次的编号标同一批人：对照下方小图，选一个编号，再点这个人。顺序随意。"}
      </Text>
      <View accessibilityRole="radiogroup" style={styles.chips}>
        {numbers.map((id) => {
          const mark = naming.points[id - 1];
          const active = id === nextNumber;
          return (
            <Pressable key={id} accessibilityRole="button"
              accessibilityLabel={`标 ${id} 号${mark === undefined ? "" : mark === null ? "（已标看不见）" : "（已点）"}`}
              accessibilityState={{ selected: active }} onPress={() => onSelectDancer?.(id)}
              style={[styles.chip, mark !== undefined && styles.chipDone, naming.problems?.[id - 1] ? styles.chipProblem : null, active && styles.chipActive]}>
              <Text style={styles.chipText}>{id}{mark === null ? " ×" : mark ? (naming.problems?.[id - 1] ? " !" : " ✓") : ""}</Text>
            </Pressable>
          );
        })}
      </View>
      {naming.hints.map((hint) => (
        <Text key={hint} style={styles.hint}>提示：{hint}</Text>
      ))}
      <AnchorFrame
        imageUri={naming.imageUri}
        imageSize={naming.imageSize}
        boxes={naming.boxes}
        points={naming.points}
        onPoint={onPoint}
        accessibilityLabel={`在 ${naming.time.toFixed(1)} 秒的画面上点 ${nextNumber} 号舞者`}
      />
      <Text accessibilityLiveRegion="polite" style={styles.status}>
        已标 {done}/{naming.expectedPeople} · {complete ? "都标完了；要重点某个人，先选他的编号" : `现在点 ${nextNumber} 号`} · 画面时刻 {naming.time.toFixed(1)} 秒
      </Text>
      {(naming.problems ?? []).map((problem, index) => problem ? (
        <Text key={index} accessibilityRole="alert" style={styles.problem}>{index + 1} 号：{problem}。选 {index + 1} 号重新点。</Text>
      ) : null)}
      {naming.reference ? (
        <View style={styles.reference}>
          <Text style={styles.referenceLabel}>第一次你标的每个人（点小图可以直接选这个编号）</Text>
          <DancerCrops reference={naming.reference} activeDancer={nextNumber} onSelect={onSelectDancer} />
        </View>
      ) : null}
      <View style={styles.row}>
        <Pressable accessibilityRole="button" accessibilityLabel="撤销上一位舞者"
          disabled={done === 0} onPress={onUndo}
          style={[styles.secondaryButton, done === 0 && styles.disabled]}>
          <Text style={styles.secondaryButtonText}>撤销上一人</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={`${nextNumber} 号这个时刻看不见`}
          onPress={onSkip}
          style={styles.secondaryButton}>
          <Text style={styles.secondaryButtonText}>{nextNumber} 号看不见</Text>
        </Pressable>
      </View>
      {naming.autoNumbered && onClear ? (
        <Pressable accessibilityRole="button" accessibilityLabel="清空编号，自己点" onPress={onClear} style={styles.secondaryButton}>
          <Text style={styles.secondaryButtonText}>清空编号，自己点</Text>
        </Pressable>
      ) : null}
      {onChangeMoment ? (
        <Pressable accessibilityRole="button" accessibilityLabel="换一个时刻"
          disabled={!naming.canChangeMoment} onPress={onChangeMoment}
          style={[styles.secondaryButton, !naming.canChangeMoment && styles.disabled]}>
          <Text style={styles.secondaryButtonText}>有人被挡住或不在画面里？换一个时刻</Text>
        </Pressable>
      ) : null}
      <Pressable accessibilityRole="button" accessibilityLabel={last ? "开始识别" : "下一个时刻"}
        disabled={!complete || hasProblem} onPress={onConfirm}
        style={[styles.primaryButton, (!complete || hasProblem) && styles.disabled]}>
        <Text style={styles.primaryButtonText}>{last ? "开始识别" : "下一个时刻"}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="取消点名" onPress={onCancel} style={styles.secondaryButton}>
        <Text style={styles.secondaryButtonText}>取消</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: STUDIO_SPACE.sm },
  title: { color: STUDIO_COLORS.text, fontSize: 16, fontWeight: "800" },
  text: { color: STUDIO_COLORS.muted, fontSize: 12, lineHeight: 18 },
  hint: { color: STUDIO_COLORS.warning, fontSize: 12, fontWeight: "700" },
  problem: { color: STUDIO_COLORS.warning, fontSize: 13, fontWeight: "700", lineHeight: 19 },
  chipProblem: { borderColor: STUDIO_COLORS.warning },
  status: { color: STUDIO_COLORS.text, fontSize: 12, fontWeight: "700" },
  frame: {
    width: "100%",
    overflow: "hidden",
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.compact,
    backgroundColor: STUDIO_COLORS.raised,
  },
  box: {
    position: "absolute",
    borderWidth: 1,
    borderColor: STUDIO_COLORS.accent,
    borderRadius: 2,
    opacity: 0.7,
  },
  marker: {
    position: "absolute",
    width: 18,
    height: 18,
    marginLeft: -9,
    marginTop: -9,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 9,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.text,
    backgroundColor: STUDIO_COLORS.accentFill,
  },
  // 贴在头顶上方：整个标签在框顶之上，不挡脸和衣服。
  markerAbove: { marginTop: -20 },
  markerText: { color: STUDIO_COLORS.text, fontSize: 11, fontWeight: "800" },
  crops: { flexDirection: "row", flexWrap: "wrap", gap: STUDIO_SPACE.xs },
  crop: {
    alignItems: "center",
    gap: 2,
    padding: 3,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: "transparent",
    backgroundColor: STUDIO_COLORS.surface,
  },
  cropActive: { borderColor: STUDIO_COLORS.accent },
  cropImage: { overflow: "hidden", borderRadius: 6, alignItems: "center", justifyContent: "center", backgroundColor: STUDIO_COLORS.raised },
  cropMissing: { color: STUDIO_COLORS.muted, fontSize: 18, fontWeight: "800" },
  cropNumber: { color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "800" },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: STUDIO_SPACE.xs },
  chip: {
    minWidth: 48,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: STUDIO_SPACE.xs,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.raised,
  },
  chipDone: { borderColor: STUDIO_COLORS.accent },
  chipActive: { borderWidth: 2, borderColor: STUDIO_COLORS.text, backgroundColor: STUDIO_COLORS.accentFill },
  chipText: { color: STUDIO_COLORS.text, fontSize: 14, fontWeight: "800" },
  reference: { gap: STUDIO_SPACE.xxs },
  referenceLabel: { color: STUDIO_COLORS.muted, fontSize: 11, fontWeight: "700" },
  row: { flexDirection: "row", gap: STUDIO_SPACE.xs },
  secondaryButton: {
    flexGrow: 1,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: STUDIO_SPACE.sm,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.raised,
  },
  secondaryButtonText: { color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "700" },
  primaryButton: {
    minHeight: 52,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.accentFill,
  },
  primaryButtonText: { color: STUDIO_COLORS.text, fontSize: 15, fontWeight: "800" },
  disabled: { opacity: 0.38 },
});
