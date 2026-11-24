import { tx, txMark } from "../i18n/tx";
/**
 * 分析失败时给用户看的话。原生层的报错是英文的技术描述，这里换成中文并给出下一步；
 * 已经是中文的（JS 侧自己抛的）原样返回；认不出来的给一句通用的话，技术原文附在后面便于排查。
 */
const KNOWN: Array<{ pattern: RegExp; text: string }> = [
  { pattern: /could not be read for detection|could not be opened|cannot open/i,
    text: txMark("读不了这段视频。请确认视频已经下载到本机（不是只在 iCloud 里），或换一段视频再试。") },
  { pattern: /decoding stopped before completion|no image buffer|could not be oriented/i,
    text: txMark("视频解码到一半停了。请重试一次；还是不行的话，这段视频的格式可能不受支持，请换一段或重新导出后再试。") },
  { pattern: /mlmodelc is missing|resource bundle/i,
    text: txMark("这个版本的应用缺少识别模型，无法分析。请更新到最新版本；现在可以先手动创建队形。") },
  { pattern: /expected output|unexpected pose output shape/i,
    text: txMark("识别模型返回的结果不对，无法分析。请更新到最新版本后重试；现在可以先手动创建队形。") },
  { pattern: /detection was cancelled/i, text: txMark("分析已取消。") },
  { pattern: /frame could not be extracted|extract.*frame/i,
    text: txMark("取不出这个时刻的画面。请重试；还是不行请换一段视频。") },
];

export function describeAnalysisError(caught: unknown): string {
  const raw = caught instanceof Error ? caught.message
    : typeof caught === "string" ? caught
      : typeof (caught as { message?: unknown })?.message === "string" ? (caught as { message: string }).message
        : "";
  if (/[一-鿿]/.test(raw)) return raw;
  const known = KNOWN.find((item) => item.pattern.test(raw));
  if (known) return tx(known.text);
  return tx("分析没有完成。请重试一次；还是不行的话，请换一段视频或手动创建队形。{0}", raw ? `（技术信息：${raw.slice(0, 160)}）` : "");
}
