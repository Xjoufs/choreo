/**
 * T-069 — AI 候选点上下文
 *
 * 轻量级 React context，用于在 AIAssistPanel 和 FormationEditor 之间
 * 传递 AI 候选点数据。候选点不入 ChoreographyContext，不持久化。
 */

import { createContext, useContext, useState, type ReactNode } from "react";

import type {
  AICandidatePoint,
  AICandidateReason,
  AICandidateRunSummary,
  AICandidateSource,
} from "../cv/aiCandidateFiltering";

/* ─── 类型 ────────────────────────────────────────────── */

export type {
  AICandidatePoint,
  AICandidateReason,
  AICandidateRunSummary,
  AICandidateSource,
};

export interface AICandidate {
  /** 临时本地 ID（在 candidates 数组内唯一） */
  id: number;
  /** 归一化 x 坐标 (0-1) */
  x: number;
  /** 归一化 y 坐标 (0-1) */
  y: number;
  /** MediaPipe 检测置信度 (0-1) */
  confidence: number;
  /** Foot-point source used for the raw image point. */
  source: AICandidateSource;
  /** Normalized image-space point (0-1) before video/stage projection. */
  rawImagePoint: AICandidatePoint;
  /** Stage-space point (0-100) after videoToStagePoint projection. */
  stagePoint: AICandidatePoint;
  /** Stage-space point before clamping when calibrated projection lands out of bounds. */
  originalStagePoint?: AICandidatePoint;
  /** Projection mode used to create stagePoint. */
  reason: AICandidateReason;
  /** Whether the stagePoint was produced via calibrated homography. */
  calibrated: boolean;
}

interface AICandidateContextValue {
  candidates: AICandidate[];
  setCandidates: React.Dispatch<React.SetStateAction<AICandidate[]>>;
  runSummary: AICandidateRunSummary | null;
  setRunSummary: React.Dispatch<React.SetStateAction<AICandidateRunSummary | null>>;
  expectedPeople: number;
  setExpectedPeople: (n: number) => void;
  activeMarkerId: string | null;
  setActiveMarkerId: (markerId: string | null) => void;
}

/* ─── Context ─────────────────────────────────────────── */

const AICandidateContext = createContext<AICandidateContextValue | null>(null);

/* ─── Provider ────────────────────────────────────────── */

export function AICandidateProvider({ children }: { children: ReactNode }) {
  const [candidates, setCandidates] = useState<AICandidate[]>([]);
  const [runSummary, setRunSummary] = useState<AICandidateRunSummary | null>(null);
  const [expectedPeople, setExpectedPeople] = useState(4);
  const [activeMarkerId, setActiveMarkerId] = useState<string | null>(null);

  return (
    <AICandidateContext.Provider
      value={{
        candidates,
        setCandidates,
        runSummary,
        setRunSummary,
        expectedPeople,
        setExpectedPeople,
        activeMarkerId,
        setActiveMarkerId,
      }}
    >
      {children}
    </AICandidateContext.Provider>
  );
}

/* ─── Hook ────────────────────────────────────────────── */

export function useAICandidates() {
  const ctx = useContext(AICandidateContext);
  if (!ctx) {
    throw new Error(
      "useAICandidates() must be used inside an <AICandidateProvider>",
    );
  }
  return ctx;
}
