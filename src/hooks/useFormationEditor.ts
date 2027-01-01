import { useCallback, useEffect, useRef, type RefObject } from "react";
import { Platform, type ViewInstance } from "react-native";

import type { Formation, FormationDancer } from "../types/formation";
import type { StageLayout } from "../utils/stageCoords";
import { nativePagePointToNormalizedStage } from "../utils/stageCoords";
import { applyDancerDepthLayer, canRevertDepthLayer, revertDancerDepthLayer, type DancerDepthLayer } from "../utils/depthUncertainty";
import { useChoreography } from "../state/useChoreography";
import { sanitizeDancerOrigins } from "../cv/slotOccupancy";
import { tx } from "../i18n/tx";

// 匿名位只代表那一张卡里的位置，选来源、报人数和带入时都要排除。
const canBringIn = (dancer: FormationDancer) => !dancer.unidentified;

/* ─── Hook ────────────────────────────────────────────── */

/**
 * useFormationEditor — 队形编辑器核心逻辑
 *
 * 提供：
 * - 当前选中队形
 * - 增删改舞者
 * - 复制队形
 * - 撤销 / 重做
 * - 键盘快捷键（Ctrl+Z / Ctrl+Y，仅 Web）
 * - 屏幕坐标 → viewBox 坐标转换
 */
export function useFormationEditor(
  stageRef: RefObject<ViewInstance | HTMLDivElement | null>,
  shortcuts?: { onUndo?: () => void; onRedo?: () => void },
) {
  const { state, dispatch } = useChoreography();

  const { selectedFormationId, choreography } = state;
  const { formations } = choreography;

  const selectedFormation =
    formations.find((f) => f.formationId === selectedFormationId) ?? null;

  const canUndo = state.formationEditHistoryPast.length > 0;
  const canRedo = state.formationEditHistoryFuture.length > 0;

  /* ── 布局引用（Native fallback） ──────────────────────── */

  const stageLayoutRef = useRef<StageLayout>({ x: 0, y: 0, width: 0, height: 0 });

  /* ── ID 生成 ────────────────────────────────────────── */

  const generateFormationId = useCallback(
    () => "f-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
    [],
  );

  /* ── 新增空队形 ─────────────────────────────────────── */

  const addFormation = useCallback(
    (name?: string) => {
      const formation: Formation = {
        formationId: generateFormationId(),
        name: (typeof name === 'string' && name.trim()) ? name.trim() : tx("队形 {0}", formations.length + 1),
        videoTime: 0,
        dancers: [],
        isAIGenerated: false,
        isManuallyEdited: true,
      };
      dispatch({ type: "ADD_FORMATION", payload: formation });
      dispatch({
        type: "SET_SELECTED_FORMATION_ID",
        payload: formation.formationId,
      });
      return formation;
    },
    [dispatch, generateFormationId, formations.length],
  );

  /* ── 下一个要加的舞者 ────────────────────────────────── */

  // 项目里已经有的舞者（编号 → 名字 / 颜色）。当前队形缺谁就先补谁，都齐了才新建编号。
  const ordered = [...formations].sort((a, b) => a.videoTime - b.videoTime);
  const selectedIndex = ordered.findIndex((f) => f.formationId === selectedFormationId);
  const knownDancers = new Map<number, FormationDancer>();
  // 离当前队形近的优先：名字是按队形存的，取最近一次出现的写法。
  [...ordered]
    .sort((a, b) => Math.abs(ordered.indexOf(a) - selectedIndex) - Math.abs(ordered.indexOf(b) - selectedIndex))
    // "?"位（没认出来的人）不是项目里的舞者：它的 id 只属于它那一张卡（审查第 1 轮必须改 2）。
    .forEach((f) => f.dancers.forEach((d) => { if (!d.unidentified && !knownDancers.has(d.id)) knownDancers.set(d.id, d); }));
  const presentIds = new Set(selectedFormation?.dancers.filter((d) => !d.unidentified).map((d) => d.id));
  const missingId = [...knownDancers.keys()].filter((id) => !presentIds.has(id)).sort((a, b) => a - b)[0];
  // 新编号取最小的空号：1 号被删掉以后，新来的人补 1 号，而不是接在最大编号后面。
  let newId = 1;
  while (knownDancers.has(newId)) newId += 1;
  const missing = missingId === undefined ? undefined : knownDancers.get(missingId)!;
  const nextDancer: Pick<FormationDancer, "id" | "name" | "color"> = missing
    ? { id: missing.id, name: missing.name, ...(missing.color ? { color: missing.color } : {}) }
    : { id: newId, name: String(newId) };

  // 空队形“带入全部舞者”的来源：时间上的上一个队形，没有就用下一个。
  const sourceFormation = [ordered[selectedIndex - 1], ordered[selectedIndex + 1]]
    .find((f) => f?.dancers.some(canBringIn));
  const adjacentSource = selectedIndex >= 0 && sourceFormation
    ? {
        formation: sourceFormation,
        count: sourceFormation.dancers.filter(canBringIn).length,
        relation: sourceFormation === ordered[selectedIndex - 1] ? "previous" as const : "next" as const,
      }
    : null;

  /* ── 在舞台空白处添加舞者 ────────────────────────────── */

  const addDancer = useCallback(
    (nx: number, ny: number) => {
      if (!selectedFormationId) return;
      if (!Number.isFinite(nx) || !Number.isFinite(ny)) return;
      if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return;

      // 归一化 (0–1) → viewBox (0–100)
      const newDancer: FormationDancer = {
        ...nextDancer,
        x: Math.round(nx * 100 * 100) / 100,
        y: Math.round(ny * 100 * 100) / 100,
      };

      const maxDancerId = state.autoAnalysis?.expectedPeople;
      const updatedDancers = sanitizeDancerOrigins([...(selectedFormation?.dancers ?? []), newDancer], maxDancerId);
      dispatch({
        type: "UPDATE_FORMATION_DANCERS",
        payload: { formationId: selectedFormationId, dancers: updatedDancers },
      });
    },
    [selectedFormationId, selectedFormation, nextDancer, state.autoAnalysis?.expectedPeople, dispatch],
  );

  /* ── 把相邻队形的舞者带进当前队形 ─────────────────────── */

  const addDancersFromAdjacent = useCallback(() => {
    if (!selectedFormationId || !selectedFormation || !adjacentSource) return;
    const present = new Set(selectedFormation.dancers.map((d) => d.id));
    const incoming = adjacentSource.formation.dancers
      .filter((d) => canBringIn(d) && !present.has(d.id))
      .map((d) => ({ ...d }));
    if (!incoming.length) return;
    const updatedDancers = sanitizeDancerOrigins([...selectedFormation.dancers, ...incoming], state.autoAnalysis?.expectedPeople);
    dispatch({
      type: "UPDATE_FORMATION_DANCERS",
      payload: { formationId: selectedFormationId, dancers: updatedDancers },
    });
  }, [selectedFormationId, selectedFormation, adjacentSource, state.autoAnalysis?.expectedPeople, dispatch]);

  /* ── 拖动舞者 ────────────────────────────────────────── */

  const moveDancer = useCallback(
    (dancerId: number, nx: number, ny: number) => {
      if (!selectedFormationId || !selectedFormation) return;
      if (!Number.isFinite(nx) || !Number.isFinite(ny)) return;
      if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return;

      // 归一化 (0–1) → viewBox (0–100)
      const x = Math.round(nx * 100 * 100) / 100;
      const y = Math.round(ny * 100 * 100) / 100;
      const dancer = selectedFormation.dancers.find((d) => d.id === dancerId);
      if (!dancer || (dancer.x === x && dancer.y === y)) return;

      const updatedDancers = selectedFormation.dancers.map((d) =>
        d.id === dancerId
          ? { ...d, x, y }
          : d,
      );
      dispatch({
        type: "UPDATE_FORMATION_DANCERS",
        payload: { formationId: selectedFormationId, dancers: updatedDancers },
      });
    },
    [selectedFormationId, selectedFormation, dispatch],
  );

  /* ── 删除舞者 ────────────────────────────────────────── */

  const deleteDancer = useCallback(
    (dancerId: number) => {
      if (!selectedFormationId || !selectedFormation) return;

      const updatedDancers = selectedFormation.dancers.filter(
        (d) => d.id !== dancerId,
      );
      dispatch({
        type: "UPDATE_FORMATION_DANCERS",
        payload: { formationId: selectedFormationId, dancers: updatedDancers },
      });
    },
    [selectedFormationId, selectedFormation, dispatch],
  );

  /* ── 修改舞者名称 ────────────────────────────────────── */

  const renameDancer = useCallback(
    (dancerId: number, name: string) => {
      if (!selectedFormationId || !selectedFormation) return;

      dispatch({ type: "RENAME_DANCER", payload: { dancerId, name } });
    },
    [selectedFormationId, selectedFormation, dispatch],
  );

  const setDancerDepthLayer = useCallback(
    (dancerId: number, layer: DancerDepthLayer) => {
      if (!selectedFormationId || !selectedFormation) return;
      dispatch({
        type: "UPDATE_FORMATION_DANCERS",
        payload: {
          formationId: selectedFormationId,
          dancers: applyDancerDepthLayer(selectedFormation.dancers, dancerId, layer),
        },
      });
    },
    [selectedFormationId, selectedFormation, dispatch],
  );

  // 识别底稿里这张卡的站位：撤回手设前后层时回到这里的值（旧档可能缺省）。
  const recognisedDancers = state.autoAnalysis?.formations.find((f) => f.formationId === selectedFormationId)?.dancers;

  const canRevertDancerDepthLayer = useCallback(
    (dancerId: number) => {
      const dancer = selectedFormation?.dancers.find((d) => d.id === dancerId);
      return !!dancer && canRevertDepthLayer(dancer, recognisedDancers);
    },
    [selectedFormation, recognisedDancers],
  );

  const revertDancerDepthLayerTo = useCallback(
    (dancerId: number) => {
      if (!selectedFormationId || !selectedFormation) return;
      const dancers = revertDancerDepthLayer(selectedFormation.dancers, dancerId, recognisedDancers);
      if (dancers === selectedFormation.dancers) return;
      dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: selectedFormationId, dancers } });
    },
    [selectedFormationId, selectedFormation, recognisedDancers, dispatch],
  );

  const setDancerColor = useCallback(
    (dancerId: number, color: string) => {
      dispatch({ type: "SET_DANCER_COLOR", payload: { dancerId, color } });
    },
    [dispatch],
  );

  const setDancerColors = useCallback(
    (dancerIds: number[], color: string) => {
      dispatch({ type: "SET_DANCER_COLORS", payload: { dancerIds, color } });
    },
    [dispatch],
  );

  const updateDancers = useCallback((updates: FormationDancer[]) => {
    if (!selectedFormationId || !selectedFormation) return;
    const byId = new Map(updates.map(d => [d.id, d]));
    const dancers = selectedFormation.dancers.map(d => byId.has(d.id) ? { ...d, ...byId.get(d.id) } : d);
    if (JSON.stringify(dancers) === JSON.stringify(selectedFormation.dancers)) return;
    dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: selectedFormationId, dancers } });
  }, [dispatch, selectedFormationId, selectedFormation]);

  const removeDancers = useCallback((ids: number[]) => {
    if (!selectedFormationId || !selectedFormation || !ids.length) return;
    dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: {
      formationId: selectedFormationId, dancers: selectedFormation.dancers.filter(d => !ids.includes(d.id)),
    } });
  }, [dispatch, selectedFormationId, selectedFormation]);

  /* ── 复制当前队形 ────────────────────────────────────── */

  const copyFormation = useCallback(() => {
    if (!selectedFormation) return;

    const newFormation: Formation = {
      ...selectedFormation,
      formationId: generateFormationId(),
      name: `${selectedFormation.name} (副本)`,
      isManuallyEdited: true,
    };
    dispatch({ type: "ADD_FORMATION", payload: newFormation });
    dispatch({
      type: "SET_SELECTED_FORMATION_ID",
      payload: newFormation.formationId,
    });
  }, [selectedFormation, dispatch, generateFormationId]);

  /* ── 撤销 / 重做 ────────────────────────────────────── */

  const undo = useCallback(() => {
    dispatch({ type: "UNDO_FORMATION_EDIT" });
  }, [dispatch]);

  const redo = useCallback(() => {
    dispatch({ type: "REDO_FORMATION_EDIT" });
  }, [dispatch]);

  /* ── 选中队形 ────────────────────────────────────────── */

  const selectFormation = useCallback(
    (id: string | null) => {
      dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: id });
    },
    [dispatch],
  );

  /* ── 屏幕 → ViewBox 坐标转换（T-065） ─────────────────── */

  /**
   * 将客户端视口坐标（clientX/clientY）映射到 viewBox (0–100) 空间。
   *
   * Web：使用 getBoundingClientRect（document-relative → viewport-relative 一致）。
   * Native：用触点相对舞台的 locationX/Y；没有时退回 measureInWindow 量到的位置。
   *
   * 按 Platform.OS 分，不能按“有没有 getBoundingClientRect”分：RN 0.82 起（Expo SDK 58 = RN 0.88）
   * 原生视图的 ref 也有 getBoundingClientRect，而原生触摸事件没有 clientX、全局 window 没有 scrollX，
   * 走网页分支会算出 NaN、每一下触摸都被当成落在舞台外面，舞者一个都拖不动。
   */
  const screenToViewBox = useCallback(
    (
      evtPageX: number,
      evtPageY: number,
      evtClientX: number,
      evtClientY: number,
      options?: { locationX?: number; locationY?: number; allowOutside?: boolean },
    ): { x: number; y: number } | null => {
      const el = stageRef.current;

      // Web: getBoundingClientRect
      if (Platform.OS === 'web' && el && typeof (el as any).getBoundingClientRect === 'function') {
        const rect = (el as any).getBoundingClientRect() as DOMRect;
        if (rect.width <= 0 || rect.height <= 0) return null;

        let clientX = evtClientX;
        if (typeof clientX !== 'number' || !Number.isFinite(clientX)) {
          clientX = evtPageX - window.scrollX;
        }
        let clientY = evtClientY;
        if (typeof clientY !== 'number' || !Number.isFinite(clientY)) {
          clientY = evtPageY - window.scrollY;
        }
        if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;

        const nx = (clientX - rect.left) / rect.width;
        const ny = (clientY - rect.top) / rect.height;
        if (!Number.isFinite(nx) || !Number.isFinite(ny)) return null;
        if (!options?.allowOutside && (nx < 0 || nx > 1 || ny < 0 || ny > 1)) return null;

        return { x: nx, y: ny };
      }

      const layout = stageLayoutRef.current;
      // The empty touch overlay receives stage-relative coordinates even when
      // an ancestor moves (e.g. video collapse) without a new stage onLayout.
      if (Number.isFinite(options?.locationX) && Number.isFinite(options?.locationY)) {
        if (layout.width <= 0 || layout.height <= 0) return null;
        const x = options!.locationX! / layout.width;
        const y = options!.locationY! / layout.height;
        if (!options?.allowOutside && (x < 0 || x > 1 || y < 0 || y > 1)) return null;
        return { x, y };
      }

      if (options?.allowOutside) {
        if (layout.width <= 0 || layout.height <= 0) return null;
        const x = (evtPageX - layout.x) / layout.width;
        const y = (evtPageY - layout.y) / layout.height;
        return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
      }

      // Native fallback for events without local coordinates.
      return nativePagePointToNormalizedStage(
        evtPageX,
        evtPageY,
        stageLayoutRef.current,
      );
    },
    [stageRef],
  );

  /* ── 键盘快捷键（仅 Web） ─────────────────────────────── */

  useEffect(() => {
    if (Platform.OS !== "web") return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const isCtrl = e.ctrlKey || e.metaKey;
      if (!isCtrl) return;
      const target = e.target as HTMLElement | null;
      if (target?.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target?.tagName ?? "")) return;
      const key = e.key.toLowerCase();

      if (key === "z" && !e.shiftKey) {
        e.preventDefault();
        (shortcuts?.onUndo ?? undo)();
      }
      if (key === "y" || (key === "z" && e.shiftKey)) {
        e.preventDefault();
        (shortcuts?.onRedo ?? redo)();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [undo, redo, shortcuts?.onUndo, shortcuts?.onRedo]);

  /* ── API ──────────────────────────────────────────────── */

  /** 对调两个编号的站位：只此队形，或从此队形起往后的所有队形。编号、名字、颜色不动。 */
  const swapDancers = useCallback((a: number, b: number, scope: "formation" | "fromHere") => {
    if (!selectedFormation) return;
    dispatch({
      type: "SWAP_DANCERS_FROM",
      payload: scope === "formation"
        ? { time: selectedFormation.videoTime, a, b, formationId: selectedFormation.formationId }
        : { time: selectedFormation.videoTime, a, b },
    });
  }, [dispatch, selectedFormation]);

  return {
    swapDancers,
    /** 当前选中的 Formation 对象，无选中时 null */
    selectedFormation,
    /** 当前选中的 formationId */
    selectedFormationId,
    /** 所有队形列表 */
    formations,
    /** 是否有可撤销的历史 */
    canUndo,
    /** 是否有可重做的历史 */
    canRedo,
    canUndoHere: state.formationEditHistoryPast.at(-1)?.selectedFormationId === selectedFormationId,
    canRedoHere: state.formationEditHistoryFuture[0]?.selectedFormationId === selectedFormationId,
    /** stageLayout ref（仅 Native fallback，Web 使用 getBoundingClientRect） */
    stageLayoutRef,
    /** 屏幕坐标 → viewBox 坐标转换 */
    screenToViewBox,

    /** 创建新空队形 */
    addFormation,
    /** 在舞台空白处添加舞者 */
    addDancer,
    /** 下一次添加会放下的舞者：先补当前队形缺的已有编号，都齐了才是新编号 */
    nextDancer,
    /** 可以整队带入的相邻队形（上一个优先），没有时 null */
    adjacentSource,
    addDancersFromAdjacent,
    /** 拖动舞者到新位置 */
    moveDancer,
    updateDancers,
    removeDancers,
    /** 删除指定舞者 */
    deleteDancer,
    /** 修改舞者名称 */
    renameDancer,
    /** 手动设置前/中/后层级 */
    setDancerDepthLayer,
    /** 手设的前后层和识别底稿不同时，可以单独撤回到识别值（含缺省） */
    canRevertDancerDepthLayer,
    revertDancerDepthLayer: revertDancerDepthLayerTo,
    /** 设置同一舞者在整支舞中的显示颜色 */
    setDancerColor,
    setDancerColors,
    /** 复制当前队形 */
    copyFormation,
    /** 撤销 */
    undo,
    /** 重做 */
    redo,
    /** 选中指定队形 */
    selectFormation,
  };
}
