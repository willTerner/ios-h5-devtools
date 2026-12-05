import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { en } from './locales/en';
import { zhCN } from './locales/zh-CN';

export type SupportedLang = 'zh-CN' | 'en';
export const LANG_STORAGE_KEY = 'ios-h5-devtools:lang';

export function normalizeLang(raw?: string | null): SupportedLang | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace('_', '-').toLowerCase();
  if (!cleaned) return null;
  if (cleaned.startsWith('zh')) return 'zh-CN';
  if (cleaned.startsWith('en')) return 'en';
  return null;
}

function getQueryLang(): SupportedLang | null {
  try {
    return normalizeLang(new URLSearchParams(location.search).get('lang'));
  } catch {
    return null;
  }
}

function getStoredLang(): SupportedLang | null {
  try {
    return normalizeLang(localStorage.getItem(LANG_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function hasExplicitClientLang(): boolean {
  return Boolean(getQueryLang() || getStoredLang());
}

export function detectInitialLanguage(): SupportedLang {
  const fromQuery = getQueryLang();
  if (fromQuery) return fromQuery;

  const fromStorage = getStoredLang();
  if (fromStorage) return fromStorage;

  const browser = normalizeLang(typeof navigator !== 'undefined' ? navigator.language : null);
  return browser || 'en';
}

const initialLang = detectInitialLanguage();

void i18n.use(initReactI18next).init({
  resources: {
    'zh-CN': { translation: zhCN },
    en: { translation: en },
  },
  lng: initialLang,
  fallbackLng: 'en',
  supportedLngs: ['zh-CN', 'en'],
  interpolation: {
    escapeValue: false,
  },
  react: {
    useSuspense: false,
  },
});

if (typeof document !== 'undefined') {
  document.documentElement.lang = initialLang;
}

i18n.on('languageChanged', (lng) => {
  const normalized = normalizeLang(lng) || 'en';
  if (typeof document !== 'undefined') {
    document.documentElement.lang = normalized;
  }
});

export async function syncLanguageToBackend(lng: SupportedLang): Promise<void> {
  try {
    await fetch('/api/language', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lang: lng }),
    });
  } catch {
    // Ignore sync errors if backend is temporarily unreachable
  }
}

export async function changeAppLanguage(lng: SupportedLang): Promise<void> {
  try {
    localStorage.setItem(LANG_STORAGE_KEY, lng);
  } catch {
    // Ignore storage write errors in restricted contexts
  }
  await i18n.changeLanguage(lng);
  await syncLanguageToBackend(lng);
}

export default i18n;
