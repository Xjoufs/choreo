import * as MediaLibrary from "expo-media-library";
import * as Sharing from "expo-sharing";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { useVideoPicker } from "../../hooks/useVideoPicker";
import type { VideoInfo } from "../../types/video";
import FocusExportPanel from "./FocusExportPanel";
import FocusProgressCard from "./FocusProgressCard";
import FocusReviewTimeline from "./FocusReviewTimeline";
import FocusVideoCanvas, { FOCUS_COLORS } from "./FocusVideoCanvas";
import { canExportFocusJob } from "./jobState";
import type {
  FocusAspectRatio,
  FocusPoint,
  FocusReviewInterval,
} from "./types";
import { useVideoFocusJob } from "./useVideoFocusJob";

export default function FocusVideoScreen() {
  const picker = useVideoPicker();
  const job = useVideoFocusJob();
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [pendingPoint, setPendingPoint] = useState<FocusPoint>();
  const [activeReview, setActiveReview] = useState<FocusReviewInterval>();
  const [aspectRatio, setAspectRatio] =
    useState<FocusAspectRatio>(job.state.aspectRatio ?? "source");
  const [previewBusy, setPreviewBusy] = useState(false);
  const [correctionBusy, setCorrectionBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const correctionRunningRef = useRef(false);
  const previewRunningRef = useRef(false);
  const pendingPreviewRef = useRef<
    { time: number; aspectRatio: FocusAspectRatio } | undefined
  >(undefined);
  const restoredAspectJobRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (
      job.state.jobId &&
      job.state.aspectRatio &&
      restoredAspectJobRef.current !== job.state.jobId
    ) {
      setAspectRatio(job.state.aspectRatio);
      restoredAspectJobRef.current = job.state.jobId;
    }
  }, [job.state.aspectRatio, job.state.jobId]);

  const selectionEnabled =
    job.state.status === "selectingTarget" ||
    Boolean(activeReview && !activeReview.resolved);
  const unresolvedMandatory = useMemo(
    () =>
      job.state.reviewIntervals.some(
        (interval) => interval.mandatory && !interval.resolved,
      ),
    [job.state.reviewIntervals],
  );
  const busy =
    picker.isLoading ||
    previewBusy ||
    correctionBusy ||
    job.state.status === "analyzing" ||
    job.state.status === "exporting";

  const importVideo = async () => {
    setMessage(undefined);
    const result = await picker.pickVideo();
    if (result.status === "cancel") return;
    if (result.status === "permission_denied") {
      setMessage("需要相册权限才能导入本地视频。");
      return;
    }
    if (result.status === "unsupported") {
      setMessage("请在 iPhone Development Build 中导入视频。");
      return;
    }
    if (result.status !== "success") {
      setMessage("视频读取失败，请重新选择本地视频。");
      return;
    }
    const validationError = validateVideo(result.videoInfo);
    if (validationError) {
      setMessage(validationError);
      return;
    }
    setCurrentTime(0);
    setPendingPoint(undefined);
    setActiveReview(undefined);
    job.selectVideo(result.videoInfo);
  };

  const confirmTarget = async () => {
    if (!pendingPoint) return;
    if (activeReview && correctionRunningRef.current) return;
    setMessage(undefined);
    try {
      if (activeReview) {
        correctionRunningRef.current = true;
        setCorrectionBusy(true);
        await job.applyCorrection({
          timeMs: activeReview.startMs,
          point: pendingPoint,
        });
        setActiveReview(undefined);
      } else {
        await job.selectTarget({
          timeMs: Math.round(currentTime * 1000),
          point: pendingPoint,
        });
      }
      setPendingPoint(undefined);
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      correctionRunningRef.current = false;
      setCorrectionBusy(false);
    }
  };

  const previewAt = async (
    time: number,
    previewAspectRatio: FocusAspectRatio = aspectRatio,
  ) => {
    if (!canExportFocusJob(job.state)) return;
    const request = { time, aspectRatio: previewAspectRatio };
    if (previewRunningRef.current) {
      pendingPreviewRef.current = request;
      return;
    }
    previewRunningRef.current = true;
    setPreviewBusy(true);
    setMessage(undefined);
    try {
      let next: typeof request | undefined = request;
      while (next) {
        pendingPreviewRef.current = undefined;
        await job.renderPreview({
          timeMs: Math.round(next.time * 1000),
          aspectRatio: next.aspectRatio,
        });
        next = pendingPreviewRef.current;
      }
    } catch (error) {
      pendingPreviewRef.current = undefined;
      setMessage(errorMessage(error));
    } finally {
      previewRunningRef.current = false;
      setPreviewBusy(false);
    }
  };

  const exportVideo = async () => {
    setMessage(undefined);
    try {
      await job.exportVideo(aspectRatio);
    } catch (error) {
      setMessage(errorMessage(error));
    }
  };

  const saveToPhotos = async () => {
    if (!job.state.outputUri) return;
    setMessage(undefined);
    try {
      const permission = await MediaLibrary.requestPermissionsAsync(true);
      if (!permission.granted) {
        setMessage("未获得相册写入权限；成片仍保留，可稍后重试。");
        return;
      }
      await MediaLibrary.saveToLibraryAsync(job.state.outputUri);
      setMessage("已保存到相册。");
    } catch (error) {
      setMessage(`保存失败，成片仍保留：${errorMessage(error)}`);
    }
  };

  const saveToFiles = async () => {
    if (!job.state.outputUri) return;
    setMessage(undefined);
    try {
      if (!(await Sharing.isAvailableAsync())) {
        setMessage("此设备暂不支持系统分享；成片仍保留。");
        return;
      }
      await Sharing.shareAsync(job.state.outputUri, {
        mimeType: "video/mp4",
        UTI: "public.mpeg-4",
      });
    } catch (error) {
      setMessage(`分享已取消或失败，成片仍保留：${errorMessage(error)}`);
    }
  };

  const reset = async () => {
    setMessage(undefined);
    try {
      await job.reset();
      setPendingPoint(undefined);
      setActiveReview(undefined);
      setCurrentTime(0);
    } catch (error) {
      setMessage(errorMessage(error));
    }
  };

  const cancel = async () => {
    setMessage(undefined);
    try {
      await job.cancel();
    } catch (error) {
      setMessage(errorMessage(error));
    }
  };

  const retry = async () => {
    setMessage(undefined);
    try {
      await job.retry();
    } catch (error) {
      setMessage(errorMessage(error));
    }
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <ScrollView
        style={styles.screen}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        <View>
          <Text style={styles.eyebrow}>IPHONE VIDEO FOCUS</Text>
          <Text style={styles.title}>单人跟拍</Text>
          <Text style={styles.subtitle}>
            自动跟随本人，并给其他人的脸打码。视频最长 10 分钟。
          </Text>
        </View>

        {Platform.OS === "web" && (
          <View style={styles.webNotice}>
            <Text style={styles.webNoticeTitle}>Windows / Web 检查模式</Text>
            <Text style={styles.webNoticeText}>
              这里只检查界面；本页面未运行 iPhone Vision、原生分析或视频导出。
            </Text>
          </View>
        )}

        {message && (
          <View style={styles.message}>
            <Text style={styles.messageText}>{message}</Text>
          </View>
        )}

        {job.state.status === "selectingVideo" && (
          <View style={styles.importCard}>
            <Text style={styles.importTitle}>先导入一段本地视频</Text>
            <Text style={styles.importCopy}>
              限 10 分钟、最长边不超过 4096 像素。源视频不会被覆盖。
            </Text>
            <Pressable
              accessibilityRole="button"
              disabled={picker.isLoading || Platform.OS === "web"}
              onPress={importVideo}
              style={[
                styles.primaryButton,
                (picker.isLoading || Platform.OS === "web") && styles.disabled,
              ]}
            >
              {picker.isLoading && (
                <ActivityIndicator size="small" color={FOCUS_COLORS.text} />
              )}
              <Text style={styles.primaryButtonText}>
                {picker.isLoading ? "正在打开相册…" : "选择视频"}
              </Text>
            </Pressable>
          </View>
        )}

        {job.state.video && (
          <FocusVideoCanvas
            video={job.state.video}
            currentTime={currentTime}
            isPlaying={isPlaying}
            selectionEnabled={selectionEnabled}
            selectedPoint={pendingPoint ?? job.state.target?.point}
            onPlayingChange={setIsPlaying}
            onTimeChange={setCurrentTime}
            onScrub={(time) => {
              setCurrentTime(time);
              if (canExportFocusJob(job.state)) {
                void previewAt(time);
              }
            }}
            onTargetPoint={setPendingPoint}
          />
        )}

        {pendingPoint && selectionEnabled && (
          <View style={styles.confirmCard}>
            <Text style={styles.confirmTitle}>
              {activeReview ? "确认校正目标" : "确认这是本人"}
            </Text>
            <Text style={styles.confirmCopy}>
              确认后才会开始本地分析。点错可直接在画面中重选。
            </Text>
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={confirmTarget}
              style={[styles.primaryButton, busy && styles.disabled]}
            >
              <Text style={styles.primaryButtonText}>
                {activeReview ? "应用本次校正" : "确认并开始分析"}
              </Text>
            </Pressable>
          </View>
        )}

        <FocusProgressCard state={job.state} previewBusy={previewBusy} />

        <FocusReviewTimeline
          intervals={job.state.reviewIntervals}
          activeId={activeReview?.id}
          disabled={correctionBusy}
          onSelect={(interval) => {
            setIsPlaying(false);
            setCurrentTime(interval.startMs / 1000);
            setPendingPoint(undefined);
            setActiveReview(
              interval.mandatory && !interval.resolved
                ? interval
                : undefined,
            );
          }}
        />

        {(job.state.status === "readyToExport" ||
          job.state.status === "exporting" ||
          job.state.status === "completed") && (
          <FocusExportPanel
            aspectRatio={aspectRatio}
            preview={job.state.previewResult}
            outputUri={job.state.outputUri}
            exportDisabled={unresolvedMandatory || !canExportFocusJob(job.state)}
            busy={busy}
            onAspectRatioChange={(value) => {
              setAspectRatio(value);
              if (canExportFocusJob(job.state)) {
                void previewAt(currentTime, value);
              }
            }}
            onPreview={() => void previewAt(currentTime)}
            onExport={() => void exportVideo()}
            onSavePhotos={() => void saveToPhotos()}
            onSaveFiles={() => void saveToFiles()}
          />
        )}

        {job.state.status === "failed" && (
          <View style={styles.failureCard}>
            <Text style={styles.failureTitle}>本次处理可重试</Text>
            <Text style={styles.failureCopy}>
              {job.state.lastError ?? "处理暂时中断，已保留可恢复的数据。"}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => void retry()}
              style={styles.primaryButton}
            >
              <Text style={styles.primaryButtonText}>重试当前阶段</Text>
            </Pressable>
          </View>
        )}

        {(job.state.status === "analyzing" ||
          job.state.status === "exporting") && (
          <Pressable
            accessibilityRole="button"
            onPress={() => void cancel()}
            style={styles.resetButton}
          >
            <Text style={styles.resetText}>取消当前处理</Text>
          </Pressable>
        )}

        {job.state.status !== "selectingVideo" && !busy && (
          <Pressable
            accessibilityRole="button"
            onPress={() => void reset()}
            style={styles.resetButton}
          >
            <Text style={styles.resetText}>结束并清理此任务</Text>
          </Pressable>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function validateVideo(video: Readonly<VideoInfo>): string | undefined {
  if (!video.uri.startsWith("file://")) {
    return "请选择已下载到本机的本地视频。";
  }
  if (
    !Number.isFinite(video.duration) ||
    video.duration <= 0 ||
    video.duration > 600
  ) {
    return "视频必须为 10 分钟以内。";
  }
  if (!video.width || !video.height) {
    return "无法读取视频尺寸，请重新选择本地视频。";
  }
  if (Math.max(video.width, video.height) > 4096) {
    return "视频最长边不能超过 4096 像素。";
  }
  return undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: FOCUS_COLORS.background },
  screen: { flex: 1 },
  content: {
    width: "100%",
    maxWidth: 620,
    alignSelf: "center",
    paddingHorizontal: 16,
    paddingTop: 18,
    paddingBottom: 44,
    gap: 14,
  },
  eyebrow: {
    color: FOCUS_COLORS.accent,
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 1.5,
  },
  title: {
    color: FOCUS_COLORS.text,
    fontSize: 28,
    fontWeight: "900",
    marginTop: 4,
  },
  subtitle: {
    color: FOCUS_COLORS.muted,
    fontSize: 12,
    lineHeight: 19,
    marginTop: 5,
  },
  webNotice: {
    borderRadius: 16,
    padding: 13,
    backgroundColor: "rgba(241,198,109,0.1)",
    borderWidth: 1,
    borderColor: "rgba(241,198,109,0.3)",
  },
  webNoticeTitle: {
    color: FOCUS_COLORS.warning,
    fontSize: 12,
    fontWeight: "800",
  },
  webNoticeText: {
    color: FOCUS_COLORS.muted,
    fontSize: 11,
    lineHeight: 17,
    marginTop: 4,
  },
  message: {
    borderRadius: 14,
    padding: 12,
    backgroundColor: FOCUS_COLORS.raised,
  },
  messageText: {
    color: FOCUS_COLORS.text,
    fontSize: 11,
    lineHeight: 17,
  },
  importCard: {
    borderRadius: 20,
    padding: 18,
    backgroundColor: FOCUS_COLORS.surface,
    borderWidth: 1,
    borderColor: FOCUS_COLORS.hairline,
  },
  importTitle: {
    color: FOCUS_COLORS.text,
    fontSize: 16,
    fontWeight: "800",
  },
  importCopy: {
    color: FOCUS_COLORS.muted,
    fontSize: 11,
    lineHeight: 17,
    marginTop: 6,
  },
  primaryButton: {
    minHeight: 46,
    marginTop: 14,
    borderRadius: 14,
    paddingHorizontal: 15,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: FOCUS_COLORS.accent,
  },
  primaryButtonText: {
    color: FOCUS_COLORS.text,
    fontSize: 13,
    fontWeight: "800",
  },
  confirmCard: {
    borderRadius: 18,
    padding: 14,
    backgroundColor: FOCUS_COLORS.surface,
    borderWidth: 1,
    borderColor: FOCUS_COLORS.success,
  },
  confirmTitle: {
    color: FOCUS_COLORS.text,
    fontSize: 14,
    fontWeight: "800",
  },
  confirmCopy: {
    color: FOCUS_COLORS.muted,
    fontSize: 11,
    lineHeight: 17,
    marginTop: 5,
  },
  failureCard: {
    borderRadius: 18,
    padding: 14,
    backgroundColor: FOCUS_COLORS.surface,
    borderWidth: 1,
    borderColor: FOCUS_COLORS.error,
  },
  failureTitle: {
    color: FOCUS_COLORS.error,
    fontSize: 14,
    fontWeight: "800",
  },
  failureCopy: {
    color: FOCUS_COLORS.muted,
    fontSize: 11,
    lineHeight: 17,
    marginTop: 5,
  },
  resetButton: {
    minHeight: 42,
    alignItems: "center",
    justifyContent: "center",
  },
  resetText: {
    color: FOCUS_COLORS.muted,
    fontSize: 11,
    fontWeight: "700",
  },
  disabled: { opacity: 0.4 },
});
