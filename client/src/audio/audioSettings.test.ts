import { describe, expect, it } from "vitest";
import {
  AUDIO_SETTINGS_STORAGE_KEY,
  DEFAULT_AUDIO_SETTINGS,
  loadAudioSettings,
  saveAudioSettings
} from "./audioSettings";

function createMemoryStorage(initialValue: string | null = null) {
  let value = initialValue;

  return {
    getItem: (key: string) => key === AUDIO_SETTINGS_STORAGE_KEY ? value : null,
    setItem: (key: string, nextValue: string) => {
      if (key === AUDIO_SETTINGS_STORAGE_KEY) {
        value = nextValue;
      }
    },
    read: () => value
  };
}

describe("audio settings", () => {
  it("defaults BGM to enabled", () => {
    const storage = createMemoryStorage();

    expect(loadAudioSettings(storage)).toEqual(DEFAULT_AUDIO_SETTINGS);
  });

  it("loads the versioned BGM preference", () => {
    const storage = createMemoryStorage(
      JSON.stringify({ audio: { bgmEnabled: false } })
    );

    expect(loadAudioSettings(storage).audio.bgmEnabled).toBe(false);
  });

  it.each(["not-json", "{}", '{"audio":{}}', '{"audio":{"bgmEnabled":"yes"}}'])(
    "falls back for invalid data: %s",
    (storedValue) => {
      expect(loadAudioSettings(createMemoryStorage(storedValue))).toEqual(
        DEFAULT_AUDIO_SETTINGS
      );
    }
  );

  it("saves the versioned settings object", () => {
    const storage = createMemoryStorage();

    saveAudioSettings({ audio: { bgmEnabled: false } }, storage);

    expect(storage.read()).toBe('{"audio":{"bgmEnabled":false}}');
  });

  it("keeps working when storage throws", () => {
    const storage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      }
    };

    expect(loadAudioSettings(storage)).toEqual(DEFAULT_AUDIO_SETTINGS);
    expect(() => saveAudioSettings(DEFAULT_AUDIO_SETTINGS, storage)).not.toThrow();
  });
});
