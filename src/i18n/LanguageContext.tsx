/**
 * T-022: Language context — manages language preference with AsyncStorage persistence.
 *
 * Supports 3 options:
 *   "system" — follow device locale, fallback to Simplified Chinese
 *   "zh"     — force Simplified Chinese
 *   "en"     — force English
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { getLocales } from "expo-localization";

import { lookup, type LocaleCode, type TranslationNamespace } from "./translations";
import { setTxLocale } from "./tx";

/* ─── Constants ─────────────────────────────────────────── */

const STORAGE_KEY = "choreostage.language.v1";

/**
 * 英文界面是否开放。2026-11-25：全应用只有设置页和几条弹窗接了翻译，选 English（或系统语言是英文）时
 * 界面是零星几处英文、其余全是中文。翻译做完之前先收起：界面固定用简体中文，存着的偏好不动，
 * 翻译完成后把这里改成 true，原来选过 English 的人直接生效。
 */
export const ENGLISH_READY = true;

/** Preferred user setting — "system" means follow device locale. */
export type LanguagePreference = "system" | LocaleCode;

/* ─── Context ───────────────────────────────────────────── */

export interface LanguageContextValue {
  /** The raw user preference as stored. */
  preference: LanguagePreference;
  /** The effectively resolved locale code (always "zh" or "en"). */
  locale: LocaleCode;
  /** Update the language preference. */
  setPreference: (pref: LanguagePreference) => Promise<void>;
  /** Translate a key from a namespace. */
  t: (ns: TranslationNamespace, key: string, vars?: Record<string, string | number>) => string;
}

const LanguageContext = createContext<LanguageContextValue | null>(null);

/* ─── Detect system locale ──────────────────────────────── */

function detectSystemLocale(): LocaleCode {
  try {
    const locales = getLocales();
    const primary = locales?.[0];
    if (primary?.languageCode === "zh") return "zh";
    return "en";
  } catch {
    return "zh"; // fallback
  }
}

/* ─── Provider ──────────────────────────────────────────── */

interface LanguageProviderProps {
  children: ReactNode;
}

export function LanguageProvider({ children }: LanguageProviderProps) {
  const [preference, setPreferenceState] = useState<LanguagePreference>("system");
  const hydratedRef = useRef(false);

  // Hydrate from AsyncStorage on mount
  useEffect(() => {
    if (hydratedRef.current) return;
    hydratedRef.current = true;

    AsyncStorage.getItem(STORAGE_KEY)
      .then((raw) => {
        if (raw === "system" || raw === "zh" || raw === "en") {
          setPreferenceState(raw as LanguagePreference);
        }
      })
      .catch(() => {
        // ignore, use default
      });
  }, []);

  const setPreference = useCallback(async (pref: LanguagePreference) => {
    setPreferenceState(pref);
    try {
      await AsyncStorage.setItem(STORAGE_KEY, pref);
    } catch {
      // ignore storage write errors
    }
  }, []);

  // Resolve effective locale
  const locale: LocaleCode = useMemo(() => {
    if (!ENGLISH_READY) return "zh";
    if (preference === "system") return detectSystemLocale();
    return preference;
  }, [preference]);

  // tx("中文") 用的是模块里的当前语言：在渲染子树之前就对齐，子树这一轮渲染拿到的就是新语言。
  setTxLocale(locale);

  const t = useCallback(
    (ns: TranslationNamespace, key: string, vars?: Record<string, string | number>) => {
      return lookup(locale, ns, key, vars);
    },
    [locale],
  );

  const value = useMemo<LanguageContextValue>(
    () => ({ preference, locale, setPreference, t }),
    [preference, locale, setPreference, t],
  );

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

/* ─── Hook ──────────────────────────────────────────────── */

export function useLanguage(): LanguageContextValue {
  const ctx = useContext(LanguageContext);
  if (!ctx) {
    throw new Error("useLanguage must be used within a LanguageProvider");
  }
  return ctx;
}

/**
 * Shorthand: returns only the t() function for convenience.
 */
export function useTranslation() {
  const { t } = useLanguage();
  return { t };
}
