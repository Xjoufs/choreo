/**
 * 标准队形模板的合成数据（测试与标定共用）：每种模板 + 随机抖动 + 透视压缩 + 单人丢失；散点负样本。
 * 随机数用固定种子，结果可重复。
 */
import { generateTemplate, templateLibrary, type TemplatePoint } from "../../src/cv/formationTemplates";

export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(random: () => number): number {
  const u = Math.max(1e-9, random());
  const v = random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** 每个人数要测的模板（每个模板族挑有代表性的排结构）。 */
export function representativeTemplates(n: number): string[] {
  const library = new Set(templateLibrary(n));
  const ids = [`row-${n}`, `column-${n}`, `diagonal-l-${n}`, `diagonal-r-${n}`];
  if (n >= 9) ids.push(`circle-center-${n}`);
  if (n >= 4) ids.push(`v-${n}`, `inverted-v-${n}`);
  if (n >= 5) ids.push(`arc-${n}`, `inverted-arc-${n}`, `circle-${n}`);
  if (n === 4 || n === 8 || n === 9) ids.push(`diamond-${n}`);
  const pyramid: Record<number, string[]> = {
    3: ["triangle-1-2", "triangle-2-1"], 6: ["triangle-1-2-3", "triangle-3-2-1"], 10: ["triangle-1-2-3-4", "triangle-4-3-2-1"],
    15: ["triangle-1-2-3-4-5"],
  };
  ids.push(...(pyramid[n] ?? []));
  if (n >= 3) {
    const a = Math.ceil(n / 2);
    const b = Math.floor(n / 2);
    if (a !== b) ids.push(`${a - b === 1 && b === 1 ? "triangle" : "rows"}-${a}-${b}`, `${a - b === 1 && b === 1 ? "triangle" : "rows"}-${b}-${a}`);
    else ids.push(`rows-${a}-${b}-stagger-l`, `grid-${a}x2`);
  }
  if (n >= 5) {
    // 三排：两边一样多、中间少一个或多一个（2-1-2、1-3-1、3-2-3、2-3-2 …）。
    const side = Math.round((n - 1) / 3);
    const middle = n - 2 * side;
    if (middle >= 1 && Math.abs(middle - side) <= 2) ids.push(`rows-${side}-${middle}-${side}`);
    if (n % 3 === 0 && n >= 9) ids.push(`grid-${n / 3}x3`);
  }
  return ids.filter((id) => library.has(id));
}

export interface SyntheticCase {
  templateId: string;
  points: TemplatePoint[];
  /** 丢失的那个人（权重低）；没有丢失时为 -1。 */
  lost: number;
}

/** 模板 → 加噪：整体缩放 0.8–1.2、平移 ±10、前后压缩 0.6–1.0、前后排宽窄不同（梯形）、抖动 σ、50% 概率一人丢失（位置偏 4–10）。 */
export function noisyTemplate(templateId: string, n: number, random: () => number, jitter = 1.8): SyntheticCase {
  const slots = generateTemplate(templateId, n)!;
  const scale = 0.8 + 0.4 * random();
  const squash = 0.6 + 0.4 * random();
  // 前后排宽窄不同（透视误差 / 站得不齐）：多排类梯形 k ∈ [-0.4, 0.8]，其余 ±0.15。
  const rowsLike = /^(rows|triangle|grid|diamond)-/.test(templateId);
  const taper = rowsLike ? -0.4 + 1.2 * random() : -0.15 + 0.3 * random();
  const shiftX = (random() - 0.5) * 20;
  const shiftY = (random() - 0.5) * 20;
  const order = slots.map((_, i) => i).sort(() => random() - 0.5);
  const points = order.map((index) => {
    const slot = slots[index];
    const y = (slot.y - 50) * squash;
    const x = (slot.x - 50) * (1 + taper * (slot.y - 50) / 50);
    return {
      x: 50 + shiftX + scale * x + jitter * gaussian(random),
      y: 50 + shiftY + scale * y + jitter * gaussian(random),
    };
  });
  let lost = -1;
  // 两个人里丢一个就只剩一个有把握的人，判不了形状：2 人不模拟丢失。
  if (n >= 3 && random() < 0.5) {
    lost = Math.floor(random() * n);
    const angle = random() * 2 * Math.PI;
    const distance = 4 + 6 * random();
    points[lost] = { x: points[lost].x + distance * Math.cos(angle), y: points[lost].y + distance * Math.sin(angle) };
  }
  return { templateId, points, lost };
}

/** 散点负样本：n 个人随机散在舞台上（两两至少隔 7）。 */
export function scatter(n: number, random: () => number): TemplatePoint[] {
  const points: TemplatePoint[] = [];
  let guard = 0;
  while (points.length < n && guard < 10_000) {
    guard += 1;
    const candidate = { x: 10 + 80 * random(), y: 15 + 70 * random() };
    if (points.every((point) => Math.hypot(point.x - candidate.x, point.y - candidate.y) >= 7)) points.push(candidate);
  }
  return points;
}

/** 两个模板摆出来的点集是否一样（同一几何，只是编号不同）。 */
export function sameGeometry(a: string, b: string, n: number): boolean {
  if (a === b) return true;
  const pa = generateTemplate(a, n);
  const pb = generateTemplate(b, n);
  if (!pa || !pb) return false;
  const key = (points: TemplatePoint[]) => points.map((p) => `${Math.round(p.x)},${Math.round(p.y)}`).sort().join(";");
  return key(pa) === key(pb);
}
