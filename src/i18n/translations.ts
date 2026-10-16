/**
 * Central translation dictionary, keyed by namespace.
 * Only keys that are referenced from src/ or app/ are kept here; add a key when a
 * component starts using it rather than pre-populating strings nobody reads.
 */

export type LocaleCode = "zh" | "en";

export type TranslationNamespace = "editor" | "settings";

export type TranslationMap = Record<string, string>;

const translations: Record<LocaleCode, Record<TranslationNamespace, TranslationMap>> = {
  zh: {
    editor: {
      loading_video: "正在加载视频...",
      mock_video: "示例视频",
    },
    settings: {
      error: "错误",
      export_failed: "导出失败",
      exported: "已导出",
      language: "语言",
      option_system: "跟随系统",
      option_zh: "简体中文",
      option_en: "English",
      project_not_found: "未找到项目",
      project_saved: "项目已保存 ({id})",
      save_error: "保存失败",
      save_failed: "项目保存失败",
      save_success: "保存成功",
    },
  },
  en: {
    editor: {
      loading_video: "Loading video...",
      mock_video: "Mock video",
    },
    settings: {
      error: "Error",
      export_failed: "Failed to export",
      exported: "Exported",
      language: "Language",
      option_system: "Follow System",
      option_zh: "简体中文",
      option_en: "English",
      project_not_found: "Project not found",
      project_saved: "Project saved ({id})",
      save_error: "Error",
      save_failed: "Failed to save project",
      save_success: "Saved",
    },
  },
};

export default translations;

/**
 * Lookup a key inside a locale's namespace. Supports basic {variable} interpolation.
 */
export function lookup(
  locale: LocaleCode,
  ns: TranslationNamespace,
  key: string,
  vars?: Record<string, string | number>,
): string {
  const value = translations[locale]?.[ns]?.[key];
  if (typeof value !== "string") return key;
  if (!vars) return value;
  return value.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? `{${k}}`));
}
