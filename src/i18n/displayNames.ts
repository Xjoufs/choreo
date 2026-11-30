/**
 * 存进项目里的名字（自动起的「队形 3 · 一排」、默认的「队形 2」）不随界面语言改写：
 * 项目可以在两种语言之间来回打开，重排编号也按中文原样匹配。只在显示的那一刻换成当前语言。
 * 用户自己起的名字不符合这些样子，原样显示。
 */
import { getTxLocale } from "./tx";

const SHAPES_EN: Record<string, string> = {
  "一排": "row",
  "一列": "column",
  "斜线": "diagonal",
  "三角形": "triangle",
  "V 字形": "V shape",
  "倒 V 字形": "inverted V",
  "自由队形": "free form",
  // 2026-11-30 标准队形新增（英文名主策划可再改）。
  "方阵": "grid",
  "菱形": "diamond",
  "弧形": "arc",
  "倒弧形": "inverted arc",
  "圆形": "circle",
};

function shapeInEnglish(shape: string): string {
  if (SHAPES_EN[shape]) return SHAPES_EN[shape];
  const rows = /^前 (\d+) 后 (\d+)$/.exec(shape);
  if (rows) return `${rows[1]} front, ${rows[2]} back`;
  return shape;
}

/** 单独显示一个形状名（如编辑器「已整理成『前 3 后 2』」）。 */
export function displayShapeLabel(shape: string): string {
  return getTxLocale() === "en" ? shapeInEnglish(shape) : shape;
}

export function displayFormationName(name: string | null | undefined): string {
  const text = name ?? "";
  if (getTxLocale() !== "en") return text;
  const auto = /^队形 (\d+)(?: · (.+))?$/.exec(text);
  if (auto) return auto[2] ? `Formation ${auto[1]} · ${shapeInEnglish(auto[2])}` : `Formation ${auto[1]}`;
  const added = /^新队形 (.+)$/.exec(text);
  if (added) return `New formation ${added[1].split(" · ").map((part, index) => index === 0 ? part : shapeInEnglish(part)).join(" · ")}`;
  const copy = /^(.*) \(副本\)$/.exec(text);
  if (copy) return `${displayFormationName(copy[1])} (copy)`;
  if (text === "队形 (已修复)") return "Formation (repaired)";
  if (text === "手工示例队形") return "Sample formation";
  return text;
}

/** 默认的项目名同理：存的是中文，显示时换。 */
export function displayProjectTitle(title: string | null | undefined): string {
  const text = title ?? "";
  if (getTxLocale() !== "en") return text;
  if (text === "未命名编舞") return "Untitled piece";
  if (text === "群舞队形练习") return "Group formation practice";
  if (text === "群舞队形练习（副本）") return "Group formation practice (copy)";
  return text;
}
