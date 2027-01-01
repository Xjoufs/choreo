import type { Formation, FormationDancer } from "../types/formation";
import type { AutoFormationAnalysisRun } from "../types/nativePose";

/** 插入更早的复制卡后，原卡上的「?」可能改号。空位的前后快照要跟着它，才能认出没有挪过的人。 */
function remapVacated(card: Formation, points: FormationDancer[]) {
  const record = card.vacated;
  if (!record || points === card.dancers) return record;
  // after 里没有匿名标记，只采信 before 和当前卡都标成匿名的编号。原始站位借用过的正号可能已是真人。
  const unknown = new Set(record.before.filter(d => d.unidentified).map(d => d.id));
  const present = new Set(record.after.map(d => d.id));
  const renamed = new Map<number, number>();
  card.dancers.forEach((d, i) => {
    if (d.unidentified && unknown.has(d.id) && present.has(d.id) && points[i].id !== d.id) renamed.set(d.id, points[i].id);
  });
  if (!renamed.size) return record;
  // 已离场的「?」只代表一个空位。若旧号被在场的人用掉，只在这份记录里避让，不占用全曲编号。
  const assigned = new Set(renamed.values());
  let spare = -1;
  for (const id of unknown) {
    if (present.has(id) || !assigned.has(id)) continue;
    while (unknown.has(spare) || assigned.has(spare)) spare--;
    renamed.set(id, spare--);
  }
  const rename = <T extends { id: number }>(d: T) => renamed.has(d.id) ? { ...d, id: renamed.get(d.id)! } : d;
  return { before: record.before.map(d => d.unidentified ? rename(d) : d), after: record.after.map(rename) };
}

/** 同一匿名号有几个可选位置时，沿用旧档原始站位就近对应的规则。一个位置只能用一次。 */
function nearestFree(spots: FormationDancer[] | undefined, point: FormationDancer, taken: Set<number>) {
  if (!spots?.length) return;
  if (spots.length === 1) return taken.has(spots[0].id) ? undefined : spots[0];
  const distance = (d: FormationDancer) => Math.hypot(d.x - point.x, d.y - point.y);
  return spots.filter(d => !taken.has(d.id)).sort((a, b) => distance(a) - distance(b))[0];
}

/** One registry per project operation, shared by editable, raw and analysis views. */
export function anonymousIdRegistry() {
  const used = new Set<number>();
  let nextFree = -1;
  // 同一张卡的原始站位、站定段和当前站位会重复引用一个匿名号。
  // 损坏的旧档还可能在同一份站位里给几个人都写这个号，保留各自的位置以便另一份站位对应。
  const byCard = new Map<string, Map<number, FormationDancer[]>>();
  function dancers(card: string, list: FormationDancer[]) {
    if (!list?.some(d => d.unidentified)) return list;
    const mapping = byCard.get(card) ?? new Map<number, FormationDancer[]>();
    byCard.set(card, mapping);
    const original = new Set(list.map(d => d.id));
    const placed = new Set(list.filter(d => !d.unidentified).map(d => d.id));
    let changed = false;
    const result = list.map(d => {
      if (!d.unidentified) return d;
      const matches = mapping.get(d.id) ?? [];
      let spot = nearestFree(matches, d, placed);
      if (!spot) {
        let id: number;
        if (Number.isSafeInteger(d.id) && d.id < 0 && !used.has(d.id) && !placed.has(d.id)) {
          id = d.id;
        } else {
          while (used.has(nextFree) || original.has(nextFree)) nextFree--;
          id = nextFree--;
        }
        used.add(id);
        spot = id === d.id ? d : { ...d, id };
        matches.push(spot);
        mapping.set(d.id, matches);
      }
      placed.add(spot.id);
      if (spot.id === d.id) return d;
      changed = true;
      return { ...d, id: spot.id };
    });
    return changed ? result : list;
  }
  function formations(list: Formation[]) {
    let changed = false;
    const result = list.map(f => {
      const points = dancers(f.formationId,f.dancers);
      // 旧版本的批量加人可能只修了当前站位，原始站位仍借用正号，或只有原始站位重号。
      const mapping = byCard.get(f.formationId);
      if (mapping && f.rawDancers) {
        const raw = f.rawDancers.filter(d => d.unidentified);
        const matched = new Set<number>();
        const missing = raw.filter(d => {
          const spot = nearestFree(mapping.get(d.id), d, matched);
          if (!spot) return true;
          matched.add(spot.id);
          return false;
        });
        const free = points.filter(d => d.unidentified && !matched.has(d.id));
        if (free.length === missing.length && missing.every(d => d.id > 0 || mapping.has(d.id))) {
          for (const d of missing) {
            const spot = nearestFree(free, d, matched)!;
            matched.add(spot.id);
            const matches = mapping.get(d.id) ?? [];
            matches.push(spot);
            mapping.set(d.id, matches);
          }
        }
      }
      const raw = f.rawDancers && dancers(f.formationId,f.rawDancers);
      if (points === f.dancers && raw === f.rawDancers) return f;
      changed = true;
      const vacated = remapVacated(f, points);
      return { ...f,dancers:points,...(raw ? {rawDancers:raw} : {}), ...(vacated ? { vacated } : {}) };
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
