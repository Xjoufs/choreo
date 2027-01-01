import { tx } from "../i18n/tx";
import { holdDraftMediaForSave } from "../services/activeDraftMedia";
import type { ChoreographyState } from "../state/ChoreographyContext";
import type { VideoInfo } from "../types/video";
import { confirmAsync } from "../utils/confirm";
import { formatTime } from "../utils/formatTime";

/** 对比原视频，不拿可能更长的队形时间轴作准。选片器给的是四舍五入后的整秒，0 表示还没量出来。 */
export async function confirmVideoRelink(
  current: Pick<ChoreographyState, "videoInfo" | "videoMetadata">,
  selected: VideoInfo,
): Promise<boolean> {
  const before = Math.round(current.videoInfo?.duration ?? current.videoMetadata?.duration ?? 0);
  const after = Math.round(selected.duration);
  if (!Number.isFinite(before) || !Number.isFinite(after) || before <= 0 || after <= 0 || before === after) return true;

  // 选片器已经拷贝完了，但作品还没接收。等待回答时，别让其他存档的清理把候选文件删了。
  const release = holdDraftMediaForSave(selected.mediaPath ?? null);
  try {
    return await confirmAsync({
      title: tx("视频时长不一致"),
      message: tx("原视频长 {0}，选中的视频长 {1}。队形时间不会改变，可能和视频对不上。", formatTime(before), formatTime(after)),
      confirmText: tx("继续关联"),
    });
  } finally {
    release();
  }
}
