import { useCallback, useEffect, useRef, useState } from "react";

import {
  rearrangeOptions,
  refitAfterRemove,
  type RefitChange,
  type RefitOption,
  type RefitScope,
} from "../cv/formationRefit";
import { countOthersMoved, type OthersMoved } from "../cv/refitMoves";
import { addOptions, FILL_GAP_KEY, refitWithVacancies } from "../cv/vacatedSpots";
import { useChoreography } from "../state/useChoreography";
import type { Formation, FormationDancer, VacatedSpots } from "../types/formation";

/**
 * 增减人 / 换摆法后的自动重排（设计稿 .workflow/dec-delivery/20-design.md 第三节）。
 *
 * 一次重排从 start* 开始，到 finish（或用户做了别的修改、换了队形）结束。期间换摆法、改范围都从
 * 开始时那份队形重新算，并用 REFIT_FORMATIONS 的 replaceLast 把上一次的结果换掉，所以撤销一步
 * 就回到重排之前。
 */

export type RefitKind = "add" | "remove" | "rearrange";

export interface RefitSession {
  kind: RefitKind;
  formationId: string;
  options: RefitOption[];
  chosenKey: string;
  scope: RefitScope;
  /** 这次重排实际改了几个队形。 */
  changedCount: number;
  /** 加人时因为已满 15 人没加的队形数。 */
  skippedFull: number;
  /** 改到的队形里，有几个把原来就在场的人也挪了位置（提示要说出来，盲测 3.1）。 */
  rearrangedCount: number;
  /** 加人时，有几个队形里新来的人顶上了刚才去掉的人的位置（主人 2026-12-25；提示照这个说）。 */
  filledCount: number;
  /** 当前队形里原来就在场、之后还在的人：挪了几个、没动几个。 */
  othersHere: OthersMoved;
}

interface ActiveRefit extends RefitSession {
  change: RefitChange | null;
  /** 重排开始前的全部队形：换摆法、改范围都从这份重新算。 */
  base: ReadonlyArray<Formation>;
  /** 上一次派发后项目应有的版本号；对不上说明中间有别的修改，这次重排就此结束。 */
  revision: number;
  /** 开始时的项目；重新载入项目后版本号会归零，光比版本号不够。 */
  projectId: string;
}

interface Applied extends Pick<RefitSession, "skippedFull" | "rearrangedCount" | "filledCount" | "othersHere"> {
  patches: Array<{ formationId: string; dancers: FormationDancer[]; vacated?: VacatedSpots }>;
}

function patchesFor(active: Pick<ActiveRefit, "kind" | "change" | "base" | "formationId" | "options">, key: string, scope: RefitScope): Applied {
  const option = active.options.find((item) => item.key === key) ?? active.options[0];
  if (!option) return { patches: [], skippedFull: 0, rearrangedCount: 0, filledCount: 0, othersHere: { moved: 0, stayed: 0 } };
  if (active.kind === "rearrange" || !active.change) {
    const before = active.base.find((formation) => formation.formationId === active.formationId)?.dancers ?? [];
    const othersHere = countOthersMoved(before, option.dancers);
    return { patches: [{ formationId: active.formationId, dancers: option.dancers }], skippedFull: 0, rearrangedCount: othersHere.moved > 0 ? 1 : 0, filledCount: 0, othersHere };
  }
  // 只有一种摆法时那不是用户选的：不传给别的队形，它们各用各的默认摆法。否则减到只剩「留着空位」一种时，
  // 别的队形也会被当成「用户选了留空位」而不收拢，条上又没有候选那一行可改（审查 42 必须改 1）。
  // 增减人带着空位的记录走（去掉时记下原来谁站在哪，加人时能顶上就顶上，见 cv/vacatedSpots）。
  const batch = refitWithVacancies(active.base, active.formationId, scope, active.change, active.options.length > 1 ? option.key : undefined);
  // 提示要照实说原来的人动没动（盲测 3.1）：每个改到的队形拿改之前的站位来比。
  const othersIn = (patch: { formationId: string; dancers: FormationDancer[] }) =>
    countOthersMoved(active.base.find((formation) => formation.formationId === patch.formationId)?.dancers ?? [], patch.dancers);
  const here = batch.patches.find((patch) => patch.formationId === active.formationId);
  return {
    patches: batch.patches.map(({ formationId, dancers, vacated }) => ({ formationId, dancers, ...(vacated ? { vacated } : {}) })), skippedFull: batch.skippedFull,
    rearrangedCount: batch.patches.filter((patch) => othersIn(patch).moved > 0).length,
    filledCount: batch.patches.filter((patch) => patch.option.key === FILL_GAP_KEY).length,
    othersHere: here ? othersIn(here) : { moved: 0, stayed: 0 },
  };
}

export function useFormationRefit() {
  const { state, dispatch } = useChoreography();
  const [active, setActive] = useState<ActiveRefit | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const stateRef = useRef(state);
  stateRef.current = state;

  // 中间有别的修改（版本号对不上）、撤销、换了队形：这次重排结束。
  useEffect(() => {
    if (!active) return;
    if (state.revision !== active.revision || state.selectedFormationId !== active.formationId || state.projectId !== active.projectId) setActive(null);
  }, [active, state.revision, state.selectedFormationId, state.projectId]);

  const begin = useCallback((kind: RefitKind, change: RefitChange | null, options: RefitOption[]): RefitSession | null => {
    const current = stateRef.current;
    const formationId = current.selectedFormationId;
    if (!formationId || options.length === 0) return null;
    const draft = { kind, change, base: current.choreography.formations, formationId, options };
    const { patches, ...outcome } = patchesFor(draft, options[0].key, "this");
    if (patches.length === 0) return null;
    dispatch({ type: "REFIT_FORMATIONS", payload: { patches } });
    const session: ActiveRefit = {
      ...draft, chosenKey: options[0].key, scope: "this",
      changedCount: patches.length, ...outcome, revision: current.revision + 1, projectId: current.projectId,
    };
    setActive(session);
    return session;
  }, [dispatch]);

  const startAdd = useCallback((dancer: Pick<FormationDancer, "id" | "name" | "color">) => {
    const current = stateRef.current;
    const formation = current.choreography.formations.find((f) => f.formationId === current.selectedFormationId);
    if (!formation) return null;
    const added = { id: dancer.id, name: dancer.name, ...(dancer.color ? { color: dancer.color } : {}) };
    return begin("add", { kind: "add", dancer: added }, addOptions(formation, added));
  }, [begin]);

  const startRemove = useCallback((ids: ReadonlyArray<number>) => {
    const current = stateRef.current;
    const formation = current.choreography.formations.find((f) => f.formationId === current.selectedFormationId);
    if (!formation) return null;
    // 只认这个队形里在场的人：不在场的编号不带去别的队形（审查 41-1b 必须改 1）。
    const present = ids.filter((id) => formation.dancers.some((dancer) => dancer.id === id));
    if (present.length === 0) return null;
    return begin("remove", { kind: "remove", ids: present }, refitAfterRemove(formation.dancers, present));
  }, [begin]);

  const startRearrange = useCallback(() => {
    const current = stateRef.current;
    const formation = current.choreography.formations.find((f) => f.formationId === current.selectedFormationId);
    if (!formation) return null;
    return begin("rearrange", null, rearrangeOptions(formation.dancers));
  }, [begin]);

  const reapply = useCallback((key: string, scope: RefitScope): RefitSession | null => {
    const session = activeRef.current;
    const current = stateRef.current;
    if (!session || current.revision !== session.revision || current.projectId !== session.projectId) return null;
    const { patches, ...outcome } = patchesFor(session, key, scope);
    if (patches.length === 0) return null;
    dispatch({ type: "REFIT_FORMATIONS", payload: { patches, replaceLast: true } });
    const next: ActiveRefit = { ...session, chosenKey: key, scope, changedCount: patches.length, ...outcome, revision: current.revision + 1 };
    setActive(next);
    return next;
  }, [dispatch]);

  const choose = useCallback((key: string) => {
    const session = activeRef.current;
    return session && session.chosenKey !== key ? reapply(key, session.scope) : null;
  }, [reapply]);

  const setScope = useCallback((scope: RefitScope) => {
    const session = activeRef.current;
    return session && session.scope !== scope ? reapply(session.chosenKey, scope) : null;
  }, [reapply]);

  const finish = useCallback(() => setActive(null), []);

  // 版本号对不上的那一帧（效果还没来得及清）不再显示。
  const session: RefitSession | null = active && state.revision === active.revision && state.selectedFormationId === active.formationId &&
    state.projectId === active.projectId ? active : null;

  return { session, startAdd, startRemove, startRearrange, choose, setScope, finish };
}
