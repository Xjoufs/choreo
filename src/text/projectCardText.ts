/**
 * 首页怎么说一支作品：卡片上的几行、读屏念的话、删除前的问话。
 * 名字常常一样（没起过名、同一支舞的几版），所以三处都写得出是哪一支：几人、几个队形、多长、有没有视频、什么时候改的
 * （盲审第九轮 1.19 / 2.9 / 3.27 / 4.51）。写的都是存档摘要里有的；没有的（旧存档没记长度）就不写，不猜。
 */
import { getTxLocale, tx } from "../i18n/tx";
import type { Formation } from "../types/formation";
import { formatTime } from "../utils/formatTime";
import { displayProjectTitle } from "./displayNames";
import { pendingReviewText } from "./pendingReviewText";

/** 存档摘要（SavedProjectListEntry）里用得到的那几样。 */
interface ProjectSummary {
  title: string;
  savedAt: string;
  dancerCount: number;
  hasVideo: boolean;
  formationCount?: number;
  summary: {
    formation: Pick<Formation, "isAIGenerated"> | null;
    hasFormations: boolean;
    hasPreview: boolean;
    unreadable: boolean;
    naming?: { rounds: number; people: number };
    duration?: number;
    recognized?: boolean;
    replacedCount?: number;
    pending?: { formations: number; transitionsAlone: number };
  };
}

/**
 * 有视频，还没有队形，也没有识别结果：识别没做完就离开了。逐帧找完人以后作品就会存下来（主人 2026-12-25：识别一做完就存项目），
 * 点开接着填人数；点名点完一次存一次，点到一半的也从那里接着点（2026-12-25 盲审第七轮 1.4）。
 * 以前这张卡写「暂无队形」「0 人」，看上去像空的、可以删。
 */
export function isUnfinishedProject(project: ProjectSummary): boolean {
  return project.hasVideo && !project.summary.unreadable && !project.summary.hasFormations && !project.summary.hasPreview;
}

/**
 * 还有几个队形等着点「正确」：和点开以后一览上写的是同一句。以前还有 5 个没确认也写绿点「可继续编辑」，
 * 接手的人只看首页，会以为都做完了（盲审第十轮 4.14）。都确认过、或者存档里没记（旧摘要还没补上）时是 null。
 */
export function pendingInProject({ summary }: ProjectSummary): string | null {
  return summary.hasFormations && !summary.unreadable && summary.pending ? pendingReviewText(summary.pending) : null;
}

export function projectStatus(project: ProjectSummary): string {
  if (project.summary.unreadable) return tx("无法读取项目");
  const { naming, replacedCount } = project.summary;
  if (isUnfinishedProject(project)) {
    const resume = naming ? tx("点名点完了 {0} 次，点开接着点", naming.rounds) : tx("识别没做完，点开接着做");
    return replacedCount ? tx("{0}\n可换回 {1} 个队形", resume, replacedCount) : resume;
  }
  if (project.summary.hasFormations) {
    const now = pendingInProject(project) ?? tx("可继续编辑");
    // 已经有队形、又重新识别到一半：点开先到编排谱，「更多」里写着「接着点名」。
    if (naming) return tx("{0} · 重新识别没做完", now);
    return project.summary.hasPreview ? tx("{0} · 有新识别结果", now) : now;
  }
  if (project.summary.hasPreview) return tx("有新识别结果");
  return replacedCount ? tx("可换回之前的 {0} 个队形", replacedCount) : tx("尚未创建队形");
}

/** 只在有话要说时才有：「可继续编辑」每张卡都一样，列表里把那一行让给修改时间。 */
export function projectNotice(project: ProjectSummary): string | null {
  const status = projectStatus(project);
  return status === tx("可继续编辑") ? null : status;
}

function peopleIn(project: ProjectSummary): number {
  return project.dancerCount || project.summary.naming?.people || 0;
}

/** 一个人都没有，也没有视频和识别结果：点开「手工创建」又退出来的那种。读不出来的不算，不知道里面有什么。 */
function isEmptyProject(project: ProjectSummary): boolean {
  return !project.summary.unreadable && !project.summary.replacedCount && !project.hasVideo && !wasRecognized(project) && peopleIn(project) === 0;
}

/** 有没有识别结果会跟着一起删掉。旧存档没记这一项：队形是识别出来的、或有还没看的新结果，就是有。 */
function wasRecognized({ summary }: ProjectSummary): boolean {
  return summary.recognized ?? (summary.hasPreview || summary.formation?.isAIGenerated === true);
}

/** 不到一秒的写出来是「0:00」，当作不知道。 */
function lengthOf(project: ProjectSummary): number | null {
  const { duration } = project.summary;
  return typeof duration === "number" && Number.isFinite(duration) && duration >= 1 ? duration : null;
}

/**
 * 几人、几个队形。「0 人」「0 个队形」读起来像坏了：空作品写 nobody 那句（「还没加人」），没做完识别的不提；
 * 连队形都没有的，状态那一行写着「尚未创建队形」。
 */
function counts(project: ProjectSummary, nobody: string): string[] {
  const people = peopleIn(project);
  const formations = project.formationCount ?? 0;
  const empty = isEmptyProject(project);
  return [
    ...(people > 0 ? [tx("{0} 人", people)] : empty && formations > 0 ? [nobody] : []),
    // 空作品带着的那一个队形是新建时送的，里面没有东西。
    ...(formations > (empty ? 1 : 0) ? [tx("{0} 个队形", formations)] : []),
  ];
}

/** 本机时区里的「几月几日」差几天：昨晚 23:50 改的，过了零点就是「昨天」。 */
function calendarDaysAgo(date: Date, now: Date): number {
  const day = (value: Date) => Date.UTC(value.getFullYear(), value.getMonth(), value.getDate());
  return Math.round((day(now) - day(date)) / 86_400_000);
}

function clockOf(date: Date): string {
  const hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, "0");
  if (getTxLocale() === "en") return `${hours % 12 || 12}:${minutes} ${hours < 12 ? "AM" : "PM"}`;
  return `${String(hours).padStart(2, "0")}:${minutes}`;
}

/** 什么时候改的。同一天做的几版靠几点几分认（盲审第九轮 2.9）；changed：放在句子里时带上「改过」。 */
function savedTime(value: string, now: Date, changed: boolean): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return tx("最近编辑");
  const days = calendarDaysAgo(date, now);
  if (days === 0) return changed ? tx("今天 {0} 改过", clockOf(date)) : tx("今天 {0}", clockOf(date));
  if (days === 1) return changed ? tx("昨天 {0} 改过", clockOf(date)) : tx("昨天 {0}", clockOf(date));
  // 日期跟着界面语言（设计稿 L-03）。
  const text = date.toLocaleDateString(getTxLocale() === "en" ? "en-US" : "zh-CN", {
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }), month: "numeric", day: "numeric",
  });
  return changed ? tx("{0} 改过", text) : text;
}

/**
 * 卡片名字下面的两行：里面有什么（几人、几个队形、多长）；带视频还是手工、什么时候改的。
 * 没做完识别的和读不出来的，第一行没有东西可写（空字串），知道几个人就写在第二行里，下面还有一行说停在哪（盲审第七轮 1.4）。
 */
export function projectCardLines(project: ProjectSummary, now: Date): { content: string; when: string } {
  const length = lengthOf(project);
  const content = counts(project, tx("还没加人"));
  const when = savedTime(project.savedAt, now, false);
  if (project.summary.unreadable || isUnfinishedProject(project)) return { content: "", when: [...content, when].join(" · ") };
  const kind = project.hasVideo ? [tx("视频")] : wasRecognized(project) ? [] : [tx("手工")];
  return { content: [...content, ...(length === null ? [] : [formatTime(length)])].join(" · "), when: [...kind, when].join(" · ") };
}

/** 同样几件事写成一句话。spoken：给读屏念的，「3:05」会念成三点零五分，写成几分几秒。 */
function describe(project: ProjectSummary, now: Date, spoken: boolean): string {
  const length = lengthOf(project);
  const seconds = Math.floor(length ?? 0);
  const long = !spoken ? tx("长 {0}", formatTime(seconds))
    : seconds < 60 ? tx("长 {0} 秒", seconds) : tx("长 {0} 分 {1} 秒", Math.floor(seconds / 60), seconds % 60);
  return [
    ...counts(project, tx("里面还没有人")),
    ...(length === null ? [] : [long]),
    ...(project.summary.unreadable ? [] : project.hasVideo ? [tx("有视频")] : wasRecognized(project) ? [] : [tx("手工创建的")]),
    savedTime(project.savedAt, now, true),
  ].join(tx("，"));
}

/** 读屏念的卡片名字：名字一样的几支，听得出是哪一支。 */
export function openProjectLabel(project: ProjectSummary, now: Date): string {
  const notice = projectNotice(project);
  return tx("打开项目 {0}，{1}", displayProjectTitle(project.title), [describe(project, now, true), ...(notice ? [notice] : [])].join(tx("，")));
}

export function deleteProjectLabel(project: ProjectSummary, now: Date): string {
  return tx("删除项目 {0}，{1}", displayProjectTitle(project.title), describe(project, now, true));
}

/**
 * 删除前问的话：先写认得出是哪一支的几件事，再写会丢什么，只提这支作品真有的东西。
 * 以前每支都写「队形和识别结果会一起删掉」「相册里的原视频不受影响」，删一支空的手工作品也这么问，
 * 让人以为点错了（盲审第九轮 2.18 / 3.27）。
 */
export function deleteProjectQuestion(project: ProjectSummary, now: Date): { title: string; detail: string } {
  const { summary } = project;
  const unfinished = isUnfinishedProject(project);
  const what = summary.unreadable ? [tx("这支作品现在读不出来")]
    : isEmptyProject(project) ? [tx("空作品")]
    : !unfinished ? []
    : [summary.naming ? tx("识别没做完，点名点完了 {0} 次", summary.naming.rounds) : tx("识别没做完")];
  const formations = project.formationCount ?? 0;
  const previous = summary.replacedCount ? tx("之前换下的 {0} 个队形也会删除。", summary.replacedCount) : "";
  const lost = unfinished ? tx("做到一半的识别会一起删掉，删除后找不回来。")
    : wasRecognized(project) ? tx("队形和识别结果会一起删掉，删除后找不回来。", formations)
    : formations > 0 && !isEmptyProject(project) ? tx("里面的队形会一起删掉，删除后找不回来。", formations)
    : tx("删除后找不回来。");
  return {
    title: tx("删除“{0}”？", displayProjectTitle(project.title)),
    detail: `${tx("{0}。", [...what, describe(project, now, false)].join(tx("，")))}\n${previous}${lost}${project.hasVideo ? tx("相册里的原视频不受影响。") : ""}`,
  };
}
