import type { SamplePlanParams } from "../../src/cv/identity/samplePlan";

export function perturbSamplePlan(
  base: SamplePlanParams, scores: Float64Array, spec?: string,
): SamplePlanParams {
  if (!spec) return base;
  const [mode, rawSeed, rawSigma] = spec.split(":");
  if (mode === "parameter") {
    const allowed = ["minSeconds", "minPerAtom", "maxPerAtom", "perVetoAtom",
      "anchorNear", "anchorRadiusS", "edgePerTrack", "ratePerSecond"];
    const value = Number(rawSigma);
    if (!allowed.includes(rawSeed) || !Number.isFinite(value) || value < 0 ||
      (["minPerAtom", "maxPerAtom", "perVetoAtom", "anchorNear", "edgePerTrack"].includes(rawSeed) && !Number.isInteger(value))) {
      throw new Error(`Invalid sample-plan parameter perturbation: ${spec}`);
    }
    return { ...base, [rawSeed]: value };
  }
  let seed = Number(rawSeed ?? 0);
  const sigma = Number(rawSigma ?? 0);
  if (!["rank2", "middle", "random", "noise"].includes(mode) || !Number.isInteger(seed) ||
      !Number.isFinite(sigma) || sigma < 0) throw new Error(`Invalid sample-plan perturbation: ${spec}`);
  const rng = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  return {
    ...base,
    chooseShot(bin, better) {
      if (mode === "middle") return bin[Math.floor((bin.length - 1) / 2)];
      if (mode === "random") return bin[Math.floor(rng() * bin.length)];
      if (mode === "rank2") {
        const ranked = [...bin].sort((a, b) => a === b ? 0 : better(a, b) ? -1 : 1);
        return ranked[Math.min(1, ranked.length - 1)];
      }
      let selected = bin[0], best = -Infinity;
      for (const g of bin) {
        const z = Math.sqrt(-2 * Math.log(Math.max(1e-12, rng()))) * Math.cos(2 * Math.PI * rng());
        const score = scores[g] + sigma * z;
        if (score > best) { best = score; selected = g; }
      }
      return selected;
    },
  };
}
