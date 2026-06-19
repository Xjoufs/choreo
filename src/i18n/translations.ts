/**
 * T-022: Central translation dictionary.
 *
 * All UI strings used in the app are defined here, keyed by namespace.
 * No raw literal strings should appear in components — always use t().
 *
 * Keys are English by convention; values are per-locale strings.
 */

export type LocaleCode = "zh" | "en";

export type TranslationNamespace =
  | "home"
  | "editor"
  | "settings"
  | "common";

/* ─── Type-safe translation map ──────────────────────────── */

export type TranslationMap = Record<string, string | Record<string, string>>;

const translations: Record<LocaleCode, Record<string, TranslationMap>> = {
  zh: {
    home: {
      heading: "舞蹈编排可视化",
      section_saved: "已保存项目",
      section_recent: "最近作品",
      section_create: "新建",
      new_choreography: "新建编排",
      preparing: "准备中...",
      loading_dancers: "正在加载舞者...",
      video_note_picker: "从相册选择一段视频开始。",
      video_note_fallback: "无可用的视频库，将使用示例视频预览。",
      dancers: "名舞者",
      beats: "拍",
      saved_at: "保存于",
      no_saved_projects: "暂无已保存项目",
      demo_mode: "演示模式",
      section_demo: "示例项目",
      demo_badge: "示例",
    },
    editor: {
      studio_title: "编排编辑器",
      subtitle: "当代舞 · 120 BPM · 4/4",
      beat: "拍号",
      calib: "标定",
      save: "保存",
      export: "导出",
      saving: "...",
      saved_check: "✓",
      calibration_banner: "标定 {count}/4",
      analyzing_video: "正在分析视频...",
      recognition_failed: "识别失败",
      no_dancers: "未检测到舞者",
      waiting_recognition: "等待识别...",
      loading_dancers: "正在加载舞者...",
      edit_mode_select: "选择",
      edit_mode_draw: "绘制",
      edit_mode_correct: "修正",
      edit_mode_move: "移动",
      edit_mode_add_point: "添加点",
      edit_mode_delete_point: "删除点",
      edit_mode_split: "分割",
      // T-047B: Edit mode guides
      edit_mode_guide_Select: "点击舞者编号选择要编辑的人",
      edit_mode_guide_Move: "拖动红色路线点修正舞者路线",
      edit_mode_guide_Add_Point: "点击舞台空白处添加路线点",
      edit_mode_guide_Delete_Point: "点击红色路线点删除该点",
      edit_mode_guide_Split: "点击路线点把路线拆成两段",
      // T-047B: Recognition source labels
      demo_data: "示例数据",
      cv_detection: "CV 检测",
      start_real_recognition: "开始真实识别",
      cv_analysis: "分析视频",
      switch_to_demo: "切换演示",
      no_dancers_detail: "未检测到舞者。请检查视频内容或重试。",
      low_confidence: "检测置信度过低，请重新识别。",
      segment_video: "视频",
      segment_stage: "舞台",
      segment_sync: "同步",
      upstage: "舞台后方",
      downstage: "舞台前方",
      proscenium: "台口",
      ai_detected: "AI 检测",
      corrected_svg: "已修正路径",
      not_calibrated: "坐标未校准 — 位置仅为近似值",
      calibrated_status: "已校准",
      visibility: "显示此舞者",
      solo: "只看此舞者",
      tool_correct: "修正",
      tool_erase: "擦除",
      tool_smooth: "平滑",
      path_strength: "路线平滑强度",
      confirmed: "已确认修改",
      confirm_action: "确认当前修改",
      done: "完成",
      dancer_prefix: "当前舞者：",
      beat_label: "拍号 {beat}",
      loading_video: "正在加载视频...",
      mock_video: "示例视频",
      save_before_leave: "有未保存的更改，是否先保存？",
      save_yes: "保存并退出",
      save_no: "直接退出",
      cancel: "取消",
      ok: "确定",
    },
    settings: {
      title: "设置",
      language: "语言",
      option_system: "跟随系统",
      option_zh: "简体中文",
      option_en: "English",
      save_success: "保存成功",
      save_error: "保存失败",
      save_failed: "项目保存失败",
      exported: "已导出",
      export_failed: "导出失败",
      error: "错误",
      project_not_found: "未找到项目",
      project_saved: "项目已保存 ({id})",
      exported_format: "已导出 (.dance)",
    },
    common: {
      back: "返回",
      confirm: "确认",
      cancel: "取消",
      done: "完成",
    },
  },

  en: {
    home: {
      heading: "Visualizing Dance Choreography",
      section_saved: "Saved Projects",
      section_recent: "Recent Works",
      section_create: "Create New",
      new_choreography: "New Choreography",
      preparing: "Preparing...",
      loading_dancers: "Loading dancers...",
      video_note_picker: "Select a video from your library to get started.",
      video_note_fallback:
        "No video library available. Mock video will be used for preview.",
      dancers: "dancers",
      beats: "beats",
      saved_at: "saved",
      no_saved_projects: "No saved projects yet",
      demo_mode: "Demo Mode",
      section_demo: "Demo",
      demo_badge: "Demo",
    },
    editor: {
      studio_title: "Studio Editor",
      subtitle: "Contemporary Piece · 120 BPM · 4/4",
      beat: "Beat",
      calib: "Calib",
      save: "Save",
      export: "Export",
      saving: "...",
      saved_check: "✓",
      calibration_banner: "Calibration {count}/4",
      analyzing_video: "Analyzing video...",
      recognition_failed: "Recognition failed",
      no_dancers: "No dancers detected",
      waiting_recognition: "Waiting for recognition...",
      loading_dancers: "Loading dancers...",
      edit_mode_select: "Select",
      edit_mode_draw: "Draw",
      edit_mode_correct: "Correct",
      edit_mode_move: "Move",
      edit_mode_add_point: "Add Point",
      edit_mode_delete_point: "Delete Point",
      edit_mode_split: "Split",
      // T-047B: Edit mode guides (Problem 5)
      edit_mode_guide_Select: "Tap dancer number to select",
      edit_mode_guide_Move: "Drag red points to adjust dancer path",
      edit_mode_guide_Add_Point: "Tap empty stage area to add a point",
      edit_mode_guide_Delete_Point: "Tap red point to remove it",
      edit_mode_guide_Split: "Tap a point to split the path",
      // T-047B: Recognition source labels (Problem 3)
      demo_data: "Demo Data",
      cv_detection: "CV Detection",
      start_real_recognition: "Start Real Recognition",
      cv_analysis: "Analyze Video",
      switch_to_demo: "Switch to Demo",
      no_dancers_detail: "No dancers detected. Check video content or retry.",
      low_confidence: "Detection confidence is too low. Please retry.",
      segment_video: "Video",
      segment_stage: "Stage",
      segment_sync: "Sync",
      upstage: "UPSTAGE",
      downstage: "DOWNSTAGE",
      proscenium: "PROSCENIUM",
      ai_detected: "AI Detected",
      corrected_svg: "Corrected",
      not_calibrated: "Uncalibrated — positions approximate",
      calibrated_status: "Calibrated",
      visibility: "Visibility",
      solo: "Solo",
      tool_correct: "Correct",
      tool_erase: "Erase",
      tool_smooth: "Smooth",
      path_strength: "Path Strength",
      confirmed: "Confirmed",
      confirm_action: "Confirm",
      done: "Done",
      beat_label: "Beat {beat}",
      loading_video: "Loading video...",
      mock_video: "Mock video",
      save_before_leave: "You have unsaved changes. Save before leaving?",
      save_yes: "Save & Leave",
      save_no: "Leave Anyway",
      cancel: "Cancel",
      ok: "OK",
    },
    settings: {
      title: "Settings",
      language: "Language",
      option_system: "Follow System",
      option_zh: "简体中文",
      option_en: "English",
      save_success: "Saved",
      save_error: "Error",
      save_failed: "Failed to save project",
      exported: "Exported",
      export_failed: "Failed to export",
      error: "Error",
      project_not_found: "Project not found",
      project_saved: "Project saved ({id})",
      exported_format: "Exported (.dance)",
    },
    common: {
      back: "Back",
      confirm: "Confirm",
      cancel: "Cancel",
      done: "Done",
    },
  },
};

export default translations;

/**
 * Lookup a dotted key inside a locale's translation map.
 * Supports basic {variable} interpolation.
 */
export function lookup(
  locale: LocaleCode,
  ns: TranslationNamespace,
  key: string,
  vars?: Record<string, string | number>,
): string {
  const nsMap = translations[locale]?.[ns];
  if (!nsMap) return key;

  const value = nsMap[key];
  if (typeof value === "string") {
    if (!vars) return value;
    return value.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? `{${k}}`));
  }
  return key;
}
