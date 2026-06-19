/**
 * T-069 — AI 候选点上下文
 *
 * 轻量级 React context，用于在 AIAssistPanel 和 FormationEditor 之间
 * 传递 AI 候选点数据。候选点不入 ChoreographyContext，不持久化。
 */

import { createContext, useContext, useState, type ReactNode } from "react";

/* ─── 类型 ────────────────────────────────────────────── */

export interface AICandidate {
  /** 临时本地 ID（在 candidates 数组内唯一） */
  id: number;
  /** 归一化 x 坐标 (0-1) */
  x: number;
  /** 归一化 y 坐标 (0-1) */
  y: number;
  /** MediaPipe 检测置信度 (0-1) */
  confidence: number;
}

interface AICandidateContextValue {
  candidates: AICandidate[];
  setCandidates: React.Dispatch<React.SetStateAction<AICandidate[]>>;
  expectedPeople: number;
  setExpectedPeople: (n: number) => void;
}

/* ─── Context ─────────────────────────────────────────── */

const AICandidateContext = createContext<AICandidateContextValue | null>(null);

/* ─── Provider ────────────────────────────────────────── */

export function AICandidateProvider({ children }: { children: ReactNode }) {
  const [candidates, setCandidates] = useState<AICandidate[]>([]);
  const [expectedPeople, setExpectedPeople] = useState(4);

  return (
    <AICandidateContext.Provider
      value={{ candidates, setCandidates, expectedPeople, setExpectedPeople }}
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
