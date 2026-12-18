import type { Formation, FormationDancer } from "../types/formation";
import type { AutoFormationAnalysisRun } from "../types/nativePose";

/** One registry per project operation, shared by editable, raw and analysis views. */
export function anonymousIdRegistry() {
  const used = new Set<number>();
  let nextFree = -1;
  const byCard = new Map<string, Map<number,number>>();
  function dancers(card: string, list: FormationDancer[]) {
    if (!list?.some(d => d.unidentified)) return list;
    const mapping = byCard.get(card) ?? new Map<number,number>();
    byCard.set(card, mapping);
    let changed = false;
    const result = list.map(d => {
      if (!d.unidentified) return d;
      let id = mapping.get(d.id);
      if (id === undefined) {
        if (Number.isSafeInteger(d.id) && d.id < 0 && !used.has(d.id)) {
          id = d.id;
        } else {
          while (used.has(nextFree)) nextFree--;
          id = nextFree--;
        }
        used.add(id);
        mapping.set(d.id,id);
      }
      if (id === d.id) return d;
      changed = true;
      return { ...d,id };
    });
    return changed ? result : list;
  }
  function formations(list: Formation[]) {
    let changed = false;
    const result = list.map(f => {
      const points = dancers(f.formationId,f.dancers);
      // 旧版本的批量加人可能只修了当前站位，原始站位仍借用正号。
      const mapping = byCard.get(f.formationId);
      if (mapping && f.rawDancers?.some(d => d.unidentified && d.id > 0 && !mapping.has(d.id))) {
        const raw = f.rawDancers.filter(d => d.unidentified);
        const matched = new Set(raw.map(d => mapping.get(d.id)));
        const free = points.filter(d => d.unidentified && !matched.has(d.id));
        const missing = raw.filter(d => !mapping.has(d.id));
        if (free.length === missing.length) {
          for (const d of missing) {
            free.sort((a,b) => Math.hypot(a.x-d.x,a.y-d.y) - Math.hypot(b.x-d.x,b.y-d.y));
            mapping.set(d.id,free.shift()!.id);
          }
        }
      }
      const raw = f.rawDancers && dancers(f.formationId,f.rawDancers);
      if (points === f.dancers && raw === f.rawDancers) return f;
      changed = true;
      return { ...f,dancers:points,...(raw ? {rawDancers:raw} : {}) };
    });
    return changed ? result : list;
  }
  function analysis(run: AutoFormationAnalysisRun) {
    const cards = formations(run.formations);
    const segments = run.segments.map(s => {
      const points = dancers(s.linkedFormationId,s.dancers);
      return points === s.dancers ? s : {...s,dancers:points};
    });
    return cards === run.formations && segments.every((s,i)=>s===run.segments[i]) ? run : {...run,formations:cards,segments};
  }
  return { formations, analysis };
}
