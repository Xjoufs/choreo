/**
 * T-069 — 当前帧 AI 点位建议 MVP
 *
 * AIAssistPanel：AI 辅助当前帧候选点建议面板。
 *
 * 工作流：
 *   1. 老师上传视频 → 暂停到某一帧
 *   2. 输入 expectedPeople（如 4）
 *   3. 点击"AI 建议点位"
 *   4. 系统只分析当前帧（editor.currentTime 对应帧）
 *   5. 返回候选点列表，显示为 pending 状态
 *   6. 老师调整（删除/拖动/手动补点）
 *   7. 老师点击"确认应用"→ 候选点写入当前 Formation.dancers
 *
 * 数据隔离：
 *   - aiCandidates 是 AICandidateContext 本地 state
 *   - 不进入 ChoreographyContext
 *   - 不持久化到 localStorage
 */

import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Feather } from "@expo/vector-icons";

import { useChoreography } from "../state/useChoreography";
import { useEditor } from "../state/useEditor";
import {
  useAICandidates,
  type AICandidate,
  type AICandidateRunSummary,
  type AICandidateSource,
} from "../state/AICandidateContext";
import {
  filterProjectedAICandidates,
  shouldWarnCalibrationProjection,
} from "../cv/aiCandidateFiltering";
import {
  createDockerRecognitionFailureSummary,
  dockerPoseResponseToCandidates,
  formatDockerRecognitionError,
  recognizeFrameWithDocker,
} from "../cv/dockerRecognitionAdapter";

import { extractFrame } from "../cv/frameExtraction";
import {
  initMediaPipePoseDetector,
  detectPose,
} from "../cv/demo/MediaPipeWebDirect";

import { INK, LINE, MUTED, RED, TEAL } from "../constants/theme";
import { videoToStagePoint } from "../utils/stageCoords";
import {
  createDraftFormationFromMarker,
  markerCandidatesToFormationDancers,
} from "../utils/formationMarkers";
import {
  analyzeDepthUncertainty,
  type DepthUncertaintyAnalysis,
} from "../utils/depthUncertainty";
import type { MarkerAIRunSummary } from "../types/formationMarker";

/** 紫色（AI 候选点主题色） */
const PURPLE = "#a855f7";

/* ─── MediaPipe 关键点索引 ────────────────────────────── */

const KP_LEFT_ANKLE = 27;
const KP_RIGHT_ANKLE = 28;
const VISIBILITY_THRESHOLD = 0.5;

/* ─── 组件 ────────────────────────────────────────────── */

interface AIAssistPanelProps {
  onApplied?: () => void;
}

export default function AIAssistPanel({ onApplied }: AIAssistPanelProps = {}) {
  const { state: choreo, dispatch: choreoDispatch } = useChoreography();
  const { state: editor } = useEditor();
  const {
    candidates,
    setCandidates,
    runSummary,
    setRunSummary,
    expectedPeople,
    setExpectedPeople,
    activeMarkerId,
  } = useAICandidates();

  /* ── 本地状态 ────────────────────────────────────────── */
  const [dancerCountText, setDancerCountText] = useState(String(expectedPeople));
  const [isRunning, setIsRunning] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const [dockerError, setDockerError] = useState<string | null>(null);

  const activeMarker = useMemo(
    () =>
      activeMarkerId
        ? choreo.choreography.formationMarkers.find(
            (marker) => marker.markerId === activeMarkerId,
          ) ?? null
        : null,
    [activeMarkerId, choreo.choreography.formationMarkers],
  );
  const analysisTime = activeMarker?.time ?? editor.currentTime;

  useEffect(() => {
    setDancerCountText(String(expectedPeople));
  }, [expectedPeople]);

  /* ── 解析舞者人数 ────────────────────────────────────── */
  const parsedCount = useMemo(() => {
    const n = parseInt(dancerCountText, 10);
    if (isNaN(n) || n < 1) return 0;
    if (n > 50) return 50;
    return n;
  }, [dancerCountText]);

  /* ── 同步到 context ──────────────────────────────────── */
  const updateExpectedPeople = (text: string) => {
    setDancerCountText(text);
    const n = parseInt(text, 10);
    if (!isNaN(n) && n >= 1 && n <= 50) {
      setExpectedPeople(n);
      if (activeMarker) {
        choreoDispatch({
          type: "UPDATE_FORMATION_MARKER",
          payload: {
            markerId: activeMarker.markerId,
            patch: { expectedPeople: n },
          },
        });
      }
    }
  };

  /* ── 视频是否就绪 ────────────────────────────────────── */
  const videoReady = Boolean(
    choreo.videoInfo?.uri &&
    choreo.videoInfo?.duration > 0 &&
    choreo.videoStatus === "loaded"
  );

  const isWeb = Platform.OS === "web";

  /* ── 当前候选点状态 ──────────────────────────────────── */
  const matched = candidates.length;
  const hasCandidates = candidates.length > 0;
  const showCalibrationProjectionWarning =
    shouldWarnCalibrationProjection(runSummary);

/** 低置信度阈值：confidence < 0.3 时标记为低置信度 */
const LOW_CONF_THRESHOLD = 0.3;

/* ── 核心：当前帧 AI 点位建议 ────────────────────────── */

  const handleDockerFrameAI = async () => {
    if (!videoReady || isRunning) return;
    if (parsedCount < 1) {
      Alert.alert("提示", "请输入有效的舞者人数（至少 1 人）");
      return;
    }

    setCandidates([]);
    setRunSummary(null);
    setDockerError(null);
    setIsRunning(true);
    if (activeMarker) {
      choreoDispatch({
        type: "UPDATE_FORMATION_MARKER",
        payload: {
          markerId: activeMarker.markerId,
          patch: { status: "running", expectedPeople: parsedCount },
        },
      });
    }
    await yieldToBrowser();

    try {
      const videoUri = choreo.videoInfo!.uri;
      const currentTime = analysisTime;
      const frame = await extractFrame(videoUri, currentTime, 0);
      const response = await recognizeFrameWithDocker({
        imageBase64: frame.imageBase64,
        expectedPeople: parsedCount,
        timestamp: currentTime,
      });
      const isCalibrated = choreo.calibration?.calibrated === true;
      const result = dockerPoseResponseToCandidates(response, {
        expectedPeople: parsedCount,
        imageWidth: frame.width,
        imageHeight: frame.height,
        projectPoint: ({ x, y }) => ({
          stagePoint: videoToStagePoint(
            x,
            y,
            frame.width,
            frame.height,
            choreo.calibration,
          ),
          calibrated: isCalibrated,
          reason: isCalibrated
            ? "calibrated_homography"
            : "uncalibrated_linear",
        }),
      });

      setCandidates(result.candidates);
      setRunSummary(result.summary);
      if (activeMarker) {
        choreoDispatch({
          type: "UPDATE_FORMATION_MARKER",
          payload: {
            markerId: activeMarker.markerId,
            patch: {
              status: result.candidates.length > 0 ? "draft" : "error",
              expectedPeople: parsedCount,
              lastRun: markerRunSummaryFromAISummary(
                result.summary,
                analyzeDepthUncertainty(result.candidates),
              ),
            },
          },
        });
      }

      if (result.candidates.length === 0) {
        Alert.alert(
          "Docker AI 未生成候选",
          "本地模型已返回结果，但没有可用站位候选。请打开 Debug 查看 raw/rejected，或切换 MediaPipe fallback。",
        );
        return;
      }

      Alert.alert(
        "Docker AI 建议完成",
        `AI 匹配 ${result.candidates.length}/${parsedCount}，模型 ${result.summary.model ?? "unknown"}。请拖动修正后确认应用。`,
      );
    } catch (err) {
      const message = formatDockerRecognitionError(err);
      setDockerError(message);
      const failureSummary = createDockerRecognitionFailureSummary({
        expectedPeople: parsedCount,
        error: message,
      });
      setRunSummary(failureSummary);
      if (activeMarker) {
        choreoDispatch({
          type: "UPDATE_FORMATION_MARKER",
          payload: {
            markerId: activeMarker.markerId,
            patch: {
              status: "error",
              expectedPeople: parsedCount,
              lastRun: markerRunSummaryFromAISummary(failureSummary),
            },
          },
        });
      }
      Alert.alert(
        "Docker AI 服务不可用",
        `无法连接本地识别服务：${message}\n\n可以启动 Docker 服务后重试，或点击 MediaPipe fallback 使用浏览器本地识别。`,
      );
    } finally {
      setIsRunning(false);
    }
  };

  const handleCurrentFrameAI = async () => {
    if (!videoReady || isRunning) return;
    if (parsedCount < 1) {
      Alert.alert("提示", "请输入有效的舞者人数（至少 1 人）");
      return;
    }

    setCandidates([]);
    setRunSummary(null);
    setDockerError(null);
    setIsRunning(true);
    if (activeMarker) {
      choreoDispatch({
        type: "UPDATE_FORMATION_MARKER",
        payload: {
          markerId: activeMarker.markerId,
          patch: { status: "running", expectedPeople: parsedCount },
        },
      });
    }
    await yieldToBrowser();

    try {
      const videoUri = choreo.videoInfo!.uri;
      const currentTime = analysisTime;

      // 1. 抽当前帧
      const frame = await extractFrame(videoUri, currentTime, 0);

      // 2. 初始化 MediaPipe WASM（静态共享，仅首次加载模型）
      await initMediaPipePoseDetector();

      // 3. base64 → HTMLImageElement
      const image = await base64ToImage(frame.imageBase64);

      // 验证图像尺寸
      if (!image.naturalWidth || !image.naturalHeight) {
        Alert.alert("抽帧失败", "当前帧图像无效，请重试。");
        return;
      }

      // 4. MediaPipe 姿态检测
      await yieldToBrowser();
      const detectionResult = detectPose(image);

      if (detectionResult.persons.length === 0) {
        setRunSummary({
          engine: "mediapipe-web",
          model: "pose_landmarker_lite",
          fallbackUsed: dockerError !== null,
          rawDetected: 0,
          acceptedCount: 0,
          expectedPeople: parsedCount,
          calibrated: choreo.calibration?.calibrated === true,
          degradedCount: 0,
          rejected: [],
        });
        Alert.alert(
          "未检测到人物",
          "MediaPipe 在当前帧未检测到人物，请确认视频画面中有人物。",
        );
        return;
      }

      // 5. 对每人的 bottom center 计算归一化坐标，并映射到舞台坐标
      const rawCandidates: AICandidate[] = detectionResult.persons
        .map((person, idx) => {
          const bottomCenter = computeBottomCenter(person.keypoints);
          const x = bottomCenter.x;
          const y = bottomCenter.y;

          // 6. 校验坐标合法性
          if (
            !Number.isFinite(x) || !Number.isFinite(y) ||
            x < 0 || x > 1 || y < 0 || y > 1
          ) {
            console.log(
              `[handleCurrentFrameAI] person idx=${idx} reason=invalid_coords x=${x} y=${y}`,
            );
            return null;
          }

          const stagePoint = videoToStagePoint(
            x * image.naturalWidth,
            y * image.naturalHeight,
            image.naturalWidth,
            image.naturalHeight,
            choreo.calibration,
          );
          if (
            !Number.isFinite(stagePoint.x) ||
            !Number.isFinite(stagePoint.y)
          ) {
            console.log(
              `[handleCurrentFrameAI] person idx=${idx} reason=invalid_stage_coords x=${stagePoint.x} y=${stagePoint.y}`,
            );
            return null;
          }

          const isCalibrated = choreo.calibration?.calibrated === true;
          return {
            id: idx + 1,
            x: Math.round((stagePoint.x / 100) * 1000) / 1000,
            y: Math.round((stagePoint.y / 100) * 1000) / 1000,
            confidence: person.score,
            source: bottomCenter.source,
            rawImagePoint: { x, y },
            stagePoint,
            reason: isCalibrated
              ? "calibrated_homography"
              : "uncalibrated_linear",
            calibrated: isCalibrated,
          };
        })
        .filter((c): c is AICandidate => c !== null);

      if (rawCandidates.length === 0) {
        setRunSummary({
          engine: "mediapipe-web",
          model: "pose_landmarker_lite",
          fallbackUsed: dockerError !== null,
          rawDetected: detectionResult.persons.length,
          acceptedCount: 0,
          expectedPeople: parsedCount,
          calibrated: choreo.calibration?.calibrated === true,
          degradedCount: 0,
          rejected: [],
        });
        Alert.alert(
          "坐标无效",
          "检测到人物但坐标不合法，请调整视频画面后重试。",
        );
        return;
      }

      const filtered = filterProjectedAICandidates(rawCandidates, {
        rawDetected: detectionResult.persons.length,
        expectedPeople: parsedCount,
        calibrated: choreo.calibration?.calibrated === true,
        engine: "mediapipe-web",
        model: "pose_landmarker_lite",
        fallbackUsed: dockerError !== null,
      });
      const finalCandidates = filtered.candidates;

      if (finalCandidates.length === 0) {
        setCandidates([]);
        setRunSummary(filtered.summary);
        Alert.alert(
          "坐标无效",
          "检测到人物，但候选点全部被过滤。请打开 Debug 查看 rejected reason，或调整视频帧后重试。",
        );
        return;
      }

      setCandidates(finalCandidates);
      setRunSummary(filtered.summary);
      if (activeMarker) {
        choreoDispatch({
          type: "UPDATE_FORMATION_MARKER",
          payload: {
            markerId: activeMarker.markerId,
            patch: {
              status: finalCandidates.length > 0 ? "draft" : "error",
              expectedPeople: parsedCount,
              lastRun: markerRunSummaryFromAISummary(
                filtered.summary,
                analyzeDepthUncertainty(finalCandidates),
              ),
            },
          },
        });
      }

      // 10. 提示
      const matchedCount = finalCandidates.length;
      const totalNeeded = parsedCount;
      const filteredCount = filtered.summary.rejected.length;
      const degradedCount = filtered.summary.degradedCount;
      const filterMessage =
        filteredCount > 0 || degradedCount > 0
          ? `\n\n原始检测 ${filtered.summary.rawDetected} 个，越界降级 ${degradedCount} 个，过滤 ${filteredCount} 个疑似误检。`
          : "";
      if (matchedCount < totalNeeded) {
        Alert.alert(
          "点位建议完成",
          `AI 匹配 ${matchedCount}/${totalNeeded}，请手动补齐缺失点位。${filterMessage}`,
        );
      } else {
        Alert.alert(
          "点位建议完成",
          `AI 匹配 ${matchedCount}/${totalNeeded}，请调整后点击确认应用。${filterMessage}`,
        );
      }
    } catch (err) {
      const message = (err as Error).message ?? String(err);
      Alert.alert("AI 识别失败", `无法完成当前帧分析：${message}`);
    } finally {
      setIsRunning(false);
    }
  };

  /* ── 确认应用：将候选点写入当前 Formation.dancers ────── */
  const handleConfirmApply = () => {
    const selectedFormationId =
      activeMarker?.linkedFormationId ?? choreo.selectedFormationId;
    if (!selectedFormationId && !activeMarker) {
      Alert.alert("提示", "请先选中一个队形");
      return;
    }

    const formation = selectedFormationId
      ? choreo.choreography.formations.find(
          (f) => f.formationId === selectedFormationId,
        )
      : null;
    if (!formation && !activeMarker) {
      Alert.alert("提示", "选中的队形不存在");
      return;
    }

    // T-074: 确认应用前检查未校准警告
    /*
    const uncalibrated = candidates.filter((c) => !c.calibrated);
    if (uncalibrated.length > 0) {
      Alert.alert(
        "未校准警告",
        `有 ${uncalibrated.length}/${candidates.length} 个候选点未完成视频四点校准，站位仅为近似映射。` +
        "\n\n确认后仍可应用，且可在舞台上手动拖动调整。不影响手动添加舞者。",
      );
      // 仅警告，不阻止写入
    }

    // 将候选点转换为 FormationDancer (0-100)
    }

    */
    const uncalibrated = candidates.filter((candidate) => !candidate.calibrated);
    if (uncalibrated.length > 0) {
      Alert.alert(
        "未校准提示",
        `有 ${uncalibrated.length}/${candidates.length} 个候选点未完成四点校准，站位仅为近似映射。\n\n确认后仍可应用，并且可以在舞台上手动拖动调整。`,
      );
    }

    const newDancers = markerCandidatesToFormationDancers(candidates);
    let appliedFormationId = selectedFormationId;

    if (activeMarker) {
      if (formation) {
        choreoDispatch({
          type: "UPDATE_FORMATION_DANCERS",
          payload: {
            formationId: formation.formationId,
            dancers: newDancers,
          },
        });
        appliedFormationId = formation.formationId;
      } else {
        const draftFormation = createDraftFormationFromMarker({
          markerId: activeMarker.markerId,
          label: activeMarker.label,
          time: activeMarker.time,
          dancers: newDancers,
        });
        choreoDispatch({ type: "ADD_FORMATION", payload: draftFormation });
        appliedFormationId = draftFormation.formationId;
      }
      choreoDispatch({
        type: "UPDATE_FORMATION_MARKER",
        payload: {
          markerId: activeMarker.markerId,
          patch: {
            status: "done",
            expectedPeople: parsedCount,
            linkedFormationId: appliedFormationId ?? undefined,
            lastRun: runSummary
              ? markerRunSummaryFromAISummary(
                  runSummary,
                  analyzeDepthUncertainty(candidates),
                )
              : activeMarker.lastRun,
          },
        },
      });
    } else if (formation) {
      choreoDispatch({
        type: "UPDATE_FORMATION_DANCERS",
        payload: {
          formationId: formation.formationId,
          dancers: newDancers,
        },
      });
      appliedFormationId = formation.formationId;
    }

    if (appliedFormationId) {
      choreoDispatch({
        type: "SET_SELECTED_FORMATION_ID",
        payload: appliedFormationId,
      });
    }

    // 清空候选点
    setCandidates([]);
    setRunSummary(null);
    setExpanded(false);
    onApplied?.();
  };

  /* ── 清除候选点 ──────────────────────────────────────── */
  const handleClearCandidates = () => {
    setCandidates([]);
    setRunSummary(null);
  };

  /* ── 渲染 ────────────────────────────────────────────── */
  if (!videoReady) {
    return null;
  }

  return (
    <View style={styles.container}>
      {/* ── 折叠标题 ─────────────────────────────────────── */}
      <Pressable
        style={[styles.header, expanded && styles.headerExpanded]}
        onPress={() => setExpanded((v) => !v)}
      >
        <Feather
          name="cpu"
          size={18}
          color={expanded ? PURPLE : INK}
        />
        <Text style={[styles.headerTitle, expanded && styles.headerTitleExpanded]}>
          AI 建议点位
        </Text>
        {hasCandidates && (
          <View style={styles.matchBadge}>
            <Text style={styles.matchBadgeText}>
              {matched}/{expectedPeople}
            </Text>
          </View>
        )}
        <Feather
          name={expanded ? "chevron-up" : "chevron-down"}
          size={16}
          color={MUTED}
        />
      </Pressable>

      {/* ── 展开内容 ─────────────────────────────────────── */}
      {expanded && (
        <View style={styles.body}>
          <View style={styles.targetRow}>
            <Text style={styles.targetText}>
              {activeMarker
                ? `当前 ${activeMarker.label} · ${formatPanelTime(activeMarker.time)}`
                : `当前播放时间 · ${formatPanelTime(editor.currentTime)}`}
            </Text>
          </View>
          {/* 舞者人数输入 */}
          <View style={styles.row}>
            <Text style={styles.label}>预计人数</Text>
            <TextInput
              style={styles.input}
              value={dancerCountText}
              onChangeText={updateExpectedPeople}
              keyboardType="number-pad"
              placeholder="4"
              editable={!isRunning}
              selectTextOnFocus
            />
            {parsedCount > 0 && (
              <Text style={styles.hint}>
                {parsedCount} 人
              </Text>
            )}
          </View>

          {/* 平台限制提示 */}
          {!isWeb && (
            <View style={styles.platformWarning}>
              <Feather name="info" size={14} color={RED} />
              <Text style={styles.platformWarningText}>
                AI 建议仅 Web 端可用，当前平台不支持
              </Text>
            </View>
          )}

          {/* AI 建议按钮 */}
          <Pressable
            style={[
              styles.suggestBtn,
              (!isWeb || isRunning || parsedCount < 1) && styles.suggestBtnDisabled,
            ]}
            onPress={handleDockerFrameAI}
            disabled={!isWeb || isRunning || parsedCount < 1}
          >
            {isRunning ? (
              <>
                <ActivityIndicator size="small" color="#ffffff" />
                <Text style={styles.suggestBtnText}>AI 分析中...</Text>
              </>
            ) : (
              <>
                <Feather name="zap" size={18} color="#ffffff" />
                <Text style={styles.suggestBtnText}>Docker AI 建议点位</Text>
              </>
            )}
          </Pressable>

          {dockerError && (
            <View style={styles.serviceError}>
              <Text style={styles.serviceErrorText}>
                Docker 服务不可用：{dockerError}
              </Text>
              <Pressable
                style={styles.fallbackBtn}
                onPress={handleCurrentFrameAI}
                disabled={isRunning}
              >
                <Feather name="cpu" size={14} color={PURPLE} />
                <Text style={styles.fallbackBtnText}>使用 MediaPipe fallback</Text>
              </Pressable>
            </View>
          )}

          {runSummary && !hasCandidates && (
            <View style={[styles.runSummary, styles.emptyRunSummary]}>
              <Text style={styles.runSummaryText}>
                {formatRunSummary(runSummary)}
              </Text>
              {runSummary.rawDetected > 0 && runSummary.acceptedCount === 0 && (
                <Text style={styles.runSummaryReasons}>
                  已运行 AI，但本轮没有可编辑候选点；请查看 rejected reason 或重新按顺序校准。
                </Text>
              )}
              {runSummary.rejected.length > 0 && (
                <Text style={styles.runSummaryReasons}>
                  {formatRejectedReasons(runSummary)}
                </Text>
              )}
              {showCalibrationProjectionWarning && (
                <Text style={styles.calibrationWarningText}>
                  当前四点校准投影不稳定，已退回近似映射生成可拖动候选；建议重新按 1 左后 / 2 右后 / 3 右前 / 4 左前 校准。
                </Text>
              )}
            </View>
          )}

          {/* ── 候选点操作栏 ─────────────────────────────── */}
          {hasCandidates && (
            <View style={styles.candidatesBar}>
              <Text style={styles.candidatesInfo}>
                AI 匹配 <Text style={styles.candidatesCount}>{matched}</Text>
                /{expectedPeople}
                {matched < expectedPeople && "，请手动补齐"}
              </Text>
              {runSummary && (
                <View style={styles.runSummary}>
                  <Text style={styles.runSummaryText}>
                    {formatRunSummary(runSummary)}
                  </Text>
                  {runSummary.rejected.length > 0 && (
                    <Text style={styles.runSummaryReasons}>
                      {formatRejectedReasons(runSummary)}
                    </Text>
                  )}
                  {showCalibrationProjectionWarning && (
                    <Text style={styles.calibrationWarningText}>
                      当前四点校准投影不稳定，已退回近似映射生成可拖动候选；建议重新按 1 左后 / 2 右后 / 3 右前 / 4 左前 校准。
                    </Text>
                  )}
                </View>
              )}
              <View style={styles.candidatesActions}>
                <Pressable
                  style={styles.confirmBtn}
                  onPress={handleConfirmApply}
                >
                  <Feather name="check" size={14} color="#ffffff" />
                  <Text style={styles.confirmBtnText}>确认应用</Text>
                </Pressable>
                <Pressable
                  style={styles.clearBtn}
                  onPress={handleClearCandidates}
                >
                  <Feather name="x" size={14} color={RED} />
                  <Text style={styles.clearBtnText}>清除</Text>
                </Pressable>
              </View>
            </View>
          )}

          {/* ── 候选点列表 ─────────────────────────────────── */}
          {hasCandidates && (
            <View style={styles.candidateList}>
              {candidates.map((c, idx) => {
                const isLowConf = c.confidence < LOW_CONF_THRESHOLD;
                return (
                  <View
                    key={c.id}
                    style={[
                      styles.candidateRow,
                      isLowConf && styles.candidateRowLowConf,
                    ]}
                  >
                    <Text style={styles.candidateIndex}>#{idx + 1}</Text>
                    <Text style={styles.candidateCoord}>
                      stage ({c.stagePoint.x.toFixed(1)}, {c.stagePoint.y.toFixed(1)}) · {formatCandidateSource(c.source)}
                      {" · "}
                      {formatCandidateReason(c)}
                      {c.originalStagePoint
                        ? ` · original (${c.originalStagePoint.x.toFixed(1)}, ${c.originalStagePoint.y.toFixed(1)})`
                        : ""}
                    </Text>
                    <Text
                      style={[
                        styles.candidateConf,
                        isLowConf && styles.candidateConfLow,
                      ]}
                    >
                      置信度 {Math.round(c.confidence * 100)}%
                      {isLowConf ? " ⚠️低" : ""}
                    </Text>
                  </View>
                );
              })}
            </View>
          )}

          {/* 说明文字 */}
          <Text style={styles.footnote}>
            分析当前帧画面，优先调用 Docker YOLO Pose 建议舞者站位。
            紫色虚线点位可在舞台上拖动和删除。
            Docker 服务不可用时可手动使用 MediaPipe fallback。
            未完成视频四点校准或校准投影不稳定时，AI 候选点为近似映射。
          </Text>
        </View>
      )}
    </View>
  );
}

/* ─── 工具函数 ─────────────────────────────────────────── */

/**
 * 计算人物的 bottom center（底部中心）。
 *
 * 优先级：
 *   1. 两脚踝中点（若两者 visibility > 0.5）
 *   2. 所有可见关键点的 bbox 底部中心
 *   3. 图像中心
 */
function markerRunSummaryFromAISummary(
  summary: AICandidateRunSummary,
  depth?: DepthUncertaintyAnalysis,
): MarkerAIRunSummary {
  return {
    engine: summary.engine,
    model: summary.model,
    rawDetected: summary.rawDetected,
    accepted: summary.acceptedCount,
    degraded: summary.degradedCount,
    rejected: summary.rejected.length,
    calibrated: summary.calibrated,
    error: summary.error,
    depthUncertain: depth?.uncertain,
    depthReasons: depth?.reasons,
  };
}

function computeBottomCenter(
  keypoints: ReadonlyArray<{ x: number; y: number; visibility: number }>,
): { x: number; y: number; source: AICandidateSource } {
  // Priority 1: 两脚踝中点
  const leftAnkle = keypoints[KP_LEFT_ANKLE];
  const rightAnkle = keypoints[KP_RIGHT_ANKLE];

  if (
    leftAnkle &&
    rightAnkle &&
    leftAnkle.visibility > VISIBILITY_THRESHOLD &&
    rightAnkle.visibility > VISIBILITY_THRESHOLD
  ) {
    return {
      x: (leftAnkle.x + rightAnkle.x) / 2,
      y: (leftAnkle.y + rightAnkle.y) / 2,
      source: "ankle_midpoint",
    };
  }

  // Priority 2: bbox 底部中心
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let hasVisible = false;

  for (const kp of keypoints) {
    if (kp.visibility > VISIBILITY_THRESHOLD) {
      minX = Math.min(minX, kp.x);
      minY = Math.min(minY, kp.y);
      maxX = Math.max(maxX, kp.x);
      maxY = Math.max(maxY, kp.y);
      hasVisible = true;
    }
  }

  if (hasVisible) {
    return {
      x: (minX + maxX) / 2,
      y: maxY,
      source: "bbox_bottom_center",
    };
  }

  // Priority 3: 图像中心
  return { x: 0.5, y: 0.5, source: "fallback_center" };
}

function formatCandidateSource(source: AICandidateSource): string {
  switch (source) {
    case "ankle_midpoint":
      return "脚踝";
    case "bbox_bottom_center":
      return "bbox";
    case "fallback_center":
      return "fallback";
    case "head_assisted_floor_estimate":
      return "头部辅助";
  }
}

function formatCandidateReason(candidate: AICandidate): string {
  switch (candidate.reason) {
    case "calibrated_homography":
      return "已校准";
    case "calibrated_out_of_bounds_clamped":
      return "越界降级";
    case "uncalibrated_linear":
      return "近似";
    case "invalid_coords":
      return "坐标无效";
  }
}

function formatRunSummary(summary: AICandidateRunSummary): string {
  const parts = [
    summary.engine,
    summary.model,
    `raw ${summary.rawDetected}`,
    `accepted ${summary.acceptedCount}/${summary.expectedPeople}`,
    `degraded ${summary.degradedCount}`,
    `rejected ${summary.rejected.length}`,
    summary.serviceLatencyMs !== undefined
      ? `${Math.round(summary.serviceLatencyMs)}ms`
      : undefined,
    summary.fallbackUsed ? "fallback" : undefined,
  ].filter(Boolean);
  return parts.join(" -> ");
}

function formatPanelTime(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const m = Math.floor(safe / 60);
  const s = Math.floor(safe % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function formatRejectedReasons(summary: AICandidateRunSummary): string {
  return summary.rejected
    .slice(0, 3)
    .map((r) => `#${r.id} ${r.reason}`)
    .join(" · ");
}

function yieldToBrowser(): Promise<void> {
  if (typeof requestAnimationFrame === "function") {
    return new Promise((resolve) => {
      requestAnimationFrame(() => setTimeout(resolve, 0));
    });
  }
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * 将 base64 data URL 解码为 HTMLImageElement。
 */
function base64ToImage(base64Url: string): Promise<HTMLImageElement> {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () =>
      reject(new Error("Failed to decode extracted frame image for MediaPipe detection"));
    img.src = base64Url;
  });
}

/* ─── 样式 ──────────────────────────────────────────────── */

const styles = StyleSheet.create({
  container: {
    marginHorizontal: 18,
    marginTop: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: LINE,
    backgroundColor: "#ffffff",
    overflow: "hidden",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 12,
    backgroundColor: "#f9fafb",
  },
  headerExpanded: {
    backgroundColor: "#f3e8ff",
    borderBottomWidth: 1,
    borderBottomColor: LINE,
  },
  headerTitle: {
    flex: 1,
    fontSize: 14,
    fontWeight: "700",
    color: INK,
  },
  headerTitleExpanded: {
    color: PURPLE,
  },

  /* ── 匹配徽章 ── */
  matchBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 10,
    backgroundColor: PURPLE,
  },
  matchBadgeText: {
    fontSize: 11,
    fontWeight: "700",
    color: "#ffffff",
  },

  body: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 10,
  },
  targetRow: {
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 6,
    backgroundColor: "#f7fbfa",
    borderWidth: 1,
    borderColor: "#d7dbdd",
  },
  targetText: {
    fontSize: 12,
    fontWeight: "700",
    color: TEAL,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  label: {
    fontSize: 14,
    fontWeight: "600",
    color: INK,
    minWidth: 72,
  },
  input: {
    flex: 1,
    height: 36,
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 6,
    paddingHorizontal: 10,
    fontSize: 16,
    fontWeight: "600",
    color: INK,
    backgroundColor: "#ffffff",
    maxWidth: 80,
  },
  hint: {
    fontSize: 12,
    color: MUTED,
    fontWeight: "500",
  },

  platformWarning: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 6,
    backgroundColor: "#fee8e8",
  },
  platformWarningText: {
    fontSize: 12,
    color: RED,
    fontWeight: "600",
    flex: 1,
  },

  /* ── AI 建议按钮 ── */
  suggestBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 14,
    borderRadius: 10,
    backgroundColor: PURPLE,
    marginTop: 4,
  },
  suggestBtnDisabled: {
    backgroundColor: "#d4d4d8",
  },
  suggestBtnText: {
    fontSize: 16,
    fontWeight: "700",
    color: "#ffffff",
  },
  serviceError: {
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: "#fecaca",
    backgroundColor: "#fff5f5",
  },
  serviceErrorText: {
    fontSize: 11,
    fontWeight: "700",
    color: RED,
  },
  fallbackBtn: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: "#e9d5ff",
    backgroundColor: "#ffffff",
  },
  fallbackBtnText: {
    fontSize: 12,
    fontWeight: "700",
    color: PURPLE,
  },

  /* ── 候选点操作栏 ── */
  candidatesBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: "#f5f3ff",
    borderWidth: 1,
    borderColor: "#e9d5ff",
  },
  candidatesInfo: {
    fontSize: 13,
    fontWeight: "500",
    color: INK,
  },
  candidatesCount: {
    fontWeight: "700",
    color: PURPLE,
  },
  runSummary: {
    flexBasis: "100%",
    gap: 2,
  },
  emptyRunSummary: {
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: "#e9d5ff",
    backgroundColor: "#f5f3ff",
  },
  runSummaryText: {
    fontSize: 11,
    fontWeight: "700",
    color: MUTED,
  },
  runSummaryReasons: {
    fontSize: 10,
    color: RED,
    fontFamily: Platform.OS === "web" ? "monospace" : undefined,
  },
  calibrationWarningText: {
    fontSize: 11,
    fontWeight: "700",
    color: "#9a6700",
    lineHeight: 16,
  },
  candidatesActions: {
    flexDirection: "row",
    gap: 8,
  },
  confirmBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: PURPLE,
  },
  confirmBtnText: {
    fontSize: 13,
    fontWeight: "700",
    color: "#ffffff",
  },
  clearBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: "#fee8e8",
    borderWidth: 1,
    borderColor: "#f5c6c6",
  },
  clearBtnText: {
    fontSize: 13,
    fontWeight: "700",
    color: RED,
  },

  /* ── 候选点列表 ── */
  candidateList: {
    gap: 4,
  },
  candidateRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 4,
    paddingHorizontal: 8,
    borderRadius: 4,
    backgroundColor: "#fafafa",
  },
  candidateRowLowConf: {
    backgroundColor: "#fff5f5",
    borderLeftWidth: 2,
    borderLeftColor: RED,
  },
  candidateIndex: {
    fontSize: 12,
    fontWeight: "700",
    color: PURPLE,
    minWidth: 24,
  },
  candidateCoord: {
    fontSize: 12,
    fontWeight: "500",
    color: INK,
    fontFamily: Platform.OS === "web" ? "monospace" : undefined,
    flex: 1,
  },
  candidateConf: {
    fontSize: 11,
    color: MUTED,
  },
  candidateConfLow: {
    color: RED,
    fontWeight: "700",
  },

  footnote: {
    fontSize: 11,
    color: MUTED,
    lineHeight: 16,
    textAlign: "center",
  },
});
