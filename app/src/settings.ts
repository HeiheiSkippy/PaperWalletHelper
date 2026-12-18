import { LANGUAGES, Language } from './strings';
import { settingsStore } from './specs/NativeSettingsStore';

export const CONSENT_VERSION = '2026-10-22';

export type Settings = { language: Language | null; consentVersion: string };

const EMPTY: Settings = { language: null, consentVersion: '' };

function isLanguage(code: unknown): code is Language {
  return LANGUAGES.some(item => item.code === code);
}

// The online app keeps its wallets beside the settings.
export function loadStored(): Record<string, unknown> | null {
  const text = settingsStore().load();
  if (text === '') {
    return null;
  }
  try {
    const data = JSON.parse(text) as unknown;
    return data !== null && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function readSettings(data: Record<string, unknown> | null): Settings {
  if (data === null) {
    return EMPTY;
  }
  return {
    language: isLanguage(data.language) ? data.language : null,
    consentVersion: typeof data.consentVersion === 'string' ? data.consentVersion : '',
  };
}

export function loadSettings(): Settings {
  return readSettings(loadStored());
}

// Keys not named in extra (the online app's send records) are kept, so saving
// wallets never drops them.
export function saveSettings(settings: Settings, extra: Record<string, unknown> = {}): boolean {
  // A keystore error throws instead of returning false; both are a failed save.
  try {
    return settingsStore().save(JSON.stringify({ ...(loadStored() ?? {}), ...extra, ...settings }));
  } catch {
    return false;
  }
}

// Replaces one key and reads it back, so the caller knows it is on disk.
export function saveStoredKey(key: string, value: unknown): boolean {
  // A keystore error throws instead of returning false; both are a failed save.
  try {
    const data = loadStored() ?? {};
    const text = JSON.stringify({ ...data, [key]: value });
    if (!settingsStore().save(text)) {
      return false;
    }
    const back = loadStored();
    return back !== null && JSON.stringify(back[key]) === JSON.stringify(value);
  } catch {
    return false;
  }
}

export function settingsTampered(): boolean {
  return settingsStore().tampered();
}
