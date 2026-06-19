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

import translations, { lookup, type LocaleCode, type TranslationNamespace } from "./translations";

/* ─── Constants ─────────────────────────────────────────── */

const STORAGE_KEY = "choreostage.language.v1";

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
  const [hydrated, setHydrated] = useState(false);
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
      })
      .finally(() => {
        setHydrated(true);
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
    if (preference === "system") return detectSystemLocale();
    return preference;
  }, [preference]);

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
