/**
 * 存进项目里的名字（自动起的「队形 3 · 一排」、默认的「队形 2」）不随界面语言改写：
 * 项目可以在两种语言之间来回打开，重排编号也按中文原样匹配。只在显示的那一刻换成当前语言。
 * 用户自己起的名字不符合这些样子，原样显示。
 * 自动名里的编号同理，只在显示的那一刻定：按队形现在排第几显示，不照存着的那个数（见 displayFormationName）。
 * 收尾 F5：审查第 2 轮 C1 以前自动起的名字后缀「2-1-2」（存进旧项目的「队形 19 · 2-1-2」）显示时也换成现在的名字
 * 「2-1-2（前后错开）」，中英文都是；存着的名字不改写（改站位时 formationShape.withShapeOfDancers 照旧认作自动名）。
 * 只换自动名（「队形 N · …」「新队形 … · …」及其副本）的后缀，用户自己起的名字不动。
 */
import { LEGACY_TWO_ONE_TWO_LABEL, TWO_ONE_TWO_LABEL } from "../cv/formationTemplates";
import { getTxLocale } from "../i18n/tx";
import { ADDED_FORMATION_NAME } from "../utils/addFormation";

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
  "各排同宽": "rows equally wide",
};

/**
 * 存着的三排写作「2-1-3」（从前往后数）。显示时说清哪头是前（盲审第八轮 1.28），和两排的「前 3 后 2」一个写法；
 * 「2-1-2（前后错开）」是主人定的叫法，不在此列。四排以上写全太长，照旧写数字。
 */
const THREE_ROWS = /^(\d+)-(\d+)-(\d+)$|^前 (\d+) 中 (\d+) 后 (\d+)$/;

function threeRowsOf(shape: string): string[] | null {
  const found = THREE_ROWS.exec(shape);
  return found && found.slice(1).filter((count) => count !== undefined);
}

function shapeInEnglish(shape: string): string {
  if (SHAPES_EN[shape]) return SHAPES_EN[shape];
  const rows = /^前 (\d+) 后 (\d+)$/.exec(shape);
  if (rows) return `${rows[1]} front, ${rows[2]} back`;
  const three = threeRowsOf(shape);
  if (three) return `${three[0]} front, ${three[1]} middle, ${three[2]} back`;
  return shape;
}

function shapeInWords(shape: string): string {
  if (getTxLocale() === "en") return shapeInEnglish(shape);
  const three = threeRowsOf(shape);
  return three ? `前 ${three[0]} 中 ${three[1]} 后 ${three[2]}` : shape;
}

/** 单独显示一个形状名（如编辑器「已整理成『前 3 后 2』」）。 */
export function displayShapeLabel(shape: string): string {
  return shapeInWords(shape);
}

/** 自动名后缀：C1 以前的「2-1-2」换成现在的名字（收尾 F5），别的原样。 */
function currentShapeLabel(shape: string): string {
  return shape === LEGACY_TWO_ONE_TWO_LABEL ? TWO_ONE_TWO_LABEL : shape;
}

/**
 * position：这个队形在它那一份队形里按时间排第几（从 1 起），就是时间条上方的数字、编辑页的「队形 5 / 8」。
 * 自动名「队形 N」「队形 N · 形状」里的 N 按 position 显示，不照存着的数：中间插入队形、改时间以后，存着的 N
 * 不再是它的位置（2026-12-23 盲审：时间条标 6 的那段，卡片和标签还叫「队形 5 · 斜线」）。存着的名字不改写。
 * 用户自己起的名字、「新队形 0:27」不带位置，原样。哪些名字算自动名只在这里认。
 * 不给 position（这个名字不在哪一份队形里）或它不是正整数时，照存着的数显示。
 */
export function displayFormationName(name: string | null | undefined, position?: number): string {
  const text = name ?? "";
  const en = getTxLocale() === "en";
  const placed = position !== undefined && Number.isInteger(position) && position > 0;
  const shape = (part: string) => shapeInWords(currentShapeLabel(part));
  // 副本先认：「队形 3 · 一排 (副本)」的后缀不是「一排 (副本)」（收尾 F5 顺手改：原来英文显示成「Formation 3 · 一排 (副本)」）。
  const copy = /^(.*) \(副本\)$/.exec(text);
  if (copy) return `${displayFormationName(copy[1], position)} ${en ? "(copy)" : "(副本)"}`;
  const auto = /^(?:队形|Formation) (\d+)(?: · (.+))?$/.exec(text);
  if (auto) {
    const head = `${en ? "Formation" : "队形"} ${placed ? position : auto[1]}`;
    return auto[2] ? `${head} · ${shape(auto[2])}` : head;
  }
  const added = ADDED_FORMATION_NAME.exec(text);
  if (added) {
    if (placed) return `${en ? "Formation" : "队形"} ${position} · ${added[2] ? shape(added[2]) : en ? "added" : "新加"}`;
    return `${en ? "New formation" : "新队形"} ${added[1]}${added[2] ? ` · ${shape(added[2])}` : ""}`;
  }
  if (!en) return text;
  // 2026-12-25 以前，没认全人的队形存的自动名只有形状（「方阵」），没有「队形 N」。
  if (shapeInEnglish(currentShapeLabel(text)) !== currentShapeLabel(text)) return shapeInEnglish(currentShapeLabel(text));
  if (text === "队形 (已修复)") return "Formation (repaired)";
  if (text === "手工示例队形") return "Sample formation";
  return text;
}

/**
 * 地方窄的卡片、标签和标题用：「队形 3 · 前 2 后 3」写成「3 · 前 2 后 3」。「队形」两个字每一个都一样，
 * 却把后面的形状挤成省略号（真实素材识别出来的名字大多这么长）。没有形状的「队形 3」和用户起的名字不变。
 */
export function numberedFormationName(name: string | null | undefined, position: number): string {
  const shown = displayFormationName(name, position);
  const bare = shown.replace(/^(?:队形|Formation) \d+ · /, "");
  if (shown === "" || /^(?:队形|Formation) \d+(?: \((?:副本|copy)\))?$/.test(bare)) return shown;
  return `${position} · ${bare}`;
}

/** 读屏念卡片用：一定带上第几个。「队形 5 · 三角形」「队形 10 · 闪电结尾」。 */
export function spokenFormationName(name: string | null | undefined, position: number): string {
  const numbered = numberedFormationName(name, position);
  return /^\d+ · /.test(numbered) ? `${getTxLocale() === "en" ? "Formation" : "队形"} ${numbered}` : numbered;
}

/**
 * 手里只有队形和它所在的那一份队形（没有现成的序号）时用：位置按时间先后数，不看数组顺序
 * （ADD_FORMATION 接在数组末尾，数组顺序不一定是时间顺序）。
 */
export function displayFormationNameIn(
  formation: { name: string; videoTime: number },
  formations: ReadonlyArray<{ videoTime: number }>,
): string {
  return displayFormationName(formation.name, 1 + formations.filter((other) => other.videoTime < formation.videoTime).length);
}

/**
 * 一行里要写两个队形、只求认得出是哪个时用：用户起过名字的写名字（太长只留开头），没起过的写「队形 3」，不带形状。
 * 「新队形 0:49」也算没起过名字：那是加进来那一刻的时间，改过起止以后容易看成它现在的时间。
 */
export function formationShortName(name: string | null | undefined, position: number): string {
  const text = (name ?? "").replace(/ \(副本\)$/, "");
  if (text === "" || /^(?:队形|Formation) \d+(?: · .+)?$/.test(text) || ADDED_FORMATION_NAME.test(text)) return displayFormationName(`队形 ${position}`, position);
  const shown = [...displayFormationName(name, position)];
  return shown.length > SHORT_NAME_LENGTH ? `${shown.slice(0, SHORT_NAME_LENGTH).join("")}…` : shown.join("");
}
const SHORT_NAME_LENGTH = 12;

/** 默认的项目名同理：存的是中文，显示时换。自动编的号跟着走（projectIdentity.nextProjectTitle）。 */
export function displayProjectTitle(title: string | null | undefined): string {
  const text = title ?? "";
  if (getTxLocale() !== "en") return text;
  const untitled = /^未命名编舞( [1-9]\d*)?$/.exec(text);
  if (untitled) return `Untitled piece${untitled[1] ?? ""}`;
  if (text === "群舞队形练习") return "Group formation practice";
  if (text === "群舞队形练习（副本）") return "Group formation practice (copy)";
  return text;
}
