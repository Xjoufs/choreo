/**
 * 存进项目里的名字（自动起的「队形 3 · 一排」、默认的「队形 2」）不随界面语言改写：
 * 项目可以在两种语言之间来回打开，重排编号也按中文原样匹配。只在显示的那一刻换成当前语言。
 * 用户自己起的名字不符合这些样子，原样显示。
 * 收尾 F5：审查第 2 轮 C1 以前自动起的名字后缀「2-1-2」（存进旧项目的「队形 19 · 2-1-2」）显示时也换成现在的名字
 * 「2-1-2（前后错开）」，中英文都是；存着的名字不改写（改站位时 formationShape.withShapeOfDancers 照旧认作自动名）。
 * 只换自动名（「队形 N · …」「新队形 … · …」及其副本）的后缀，用户自己起的名字不动。
 */
import { LEGACY_TWO_ONE_TWO_LABEL, TWO_ONE_TWO_LABEL } from "../cv/formationTemplates";
import { getTxLocale } from "../i18n/tx";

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
  // 审查第 2 轮 C1：2-1-2 按主人原话叫「2-1-2（前后错开）」。C1 以前存进项目的「2-1-2」先换成新名字再译（收尾 F5）。
  "2-1-2（前后错开）": "2-1-2 (staggered)",
  // 审查第 2 轮 C2：换摆法候选条上同名摆法的区分（formationTemplates.ts templateVariantLabel）。
  "前宽后窄": "wide front, narrow back",
  "前窄后宽": "narrow front, wide back",
  "前排偏左": "front row to the left",
  "前排偏右": "front row to the right",
  "中排偏左": "middle row to the left",
  "中排偏右": "middle row to the right",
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

/** 自动名后缀：C1 以前的「2-1-2」换成现在的名字（收尾 F5），别的原样。 */
function currentShapeLabel(shape: string): string {
  return shape === LEGACY_TWO_ONE_TWO_LABEL ? TWO_ONE_TWO_LABEL : shape;
}

export function displayFormationName(name: string | null | undefined): string {
  const text = name ?? "";
  const en = getTxLocale() === "en";
  const shape = (part: string) => (en ? shapeInEnglish(currentShapeLabel(part)) : currentShapeLabel(part));
  // 副本先认：「队形 3 · 一排 (副本)」的后缀不是「一排 (副本)」（收尾 F5 顺手改：原来英文显示成「Formation 3 · 一排 (副本)」）。
  const copy = /^(.*) \(副本\)$/.exec(text);
  if (copy) return `${displayFormationName(copy[1])} ${en ? "(copy)" : "(副本)"}`;
  const auto = /^队形 (\d+)(?: · (.+))?$/.exec(text);
  if (auto) {
    if (!auto[2]) return en ? `Formation ${auto[1]}` : text;
    return `${en ? "Formation" : "队形"} ${auto[1]} · ${shape(auto[2])}`;
  }
  const added = /^新队形 (.+)$/.exec(text);
  if (added) {
    return `${en ? "New formation" : "新队形"} ${added[1].split(" · ").map((part, index) => index === 0 ? part : shape(part)).join(" · ")}`;
  }
  if (!en) return text;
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
