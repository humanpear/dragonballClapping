export const AUDIO_SETTINGS_STORAGE_KEY = "dragonball-clapping.settings.v1";

export interface AudioSettings {
  audio: {
    bgmEnabled: boolean;
  };
}

export const DEFAULT_AUDIO_SETTINGS: AudioSettings = {
  audio: {
    bgmEnabled: true
  }
};

type SettingsStorage = Pick<Storage, "getItem" | "setItem">;

function createDefaultSettings(): AudioSettings {
  return {
    audio: {
      bgmEnabled: DEFAULT_AUDIO_SETTINGS.audio.bgmEnabled
    }
  };
}

function getBrowserStorage(): SettingsStorage | null {
  if (typeof window === "undefined") {
    return null;
  }

  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadAudioSettings(
  storage: SettingsStorage | null = getBrowserStorage()
): AudioSettings {
  if (!storage) {
    return createDefaultSettings();
  }

  try {
    const storedValue = storage.getItem(AUDIO_SETTINGS_STORAGE_KEY);
    if (!storedValue) {
      return createDefaultSettings();
    }

    const parsedValue: unknown = JSON.parse(storedValue);
    if (
      typeof parsedValue === "object" &&
      parsedValue !== null &&
      "audio" in parsedValue &&
      typeof parsedValue.audio === "object" &&
      parsedValue.audio !== null &&
      "bgmEnabled" in parsedValue.audio &&
      typeof parsedValue.audio.bgmEnabled === "boolean"
    ) {
      return {
        audio: {
          bgmEnabled: parsedValue.audio.bgmEnabled
        }
      };
    }
  } catch {
    // Corrupt or unavailable storage falls back to a safe default.
  }

  return createDefaultSettings();
}

export function saveAudioSettings(
  settings: AudioSettings,
  storage: SettingsStorage | null = getBrowserStorage()
): void {
  if (!storage) {
    return;
  }

  try {
    storage.setItem(AUDIO_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Audio remains usable for this session even when persistence is unavailable.
  }
}
