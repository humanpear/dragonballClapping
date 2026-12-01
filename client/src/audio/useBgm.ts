import { useCallback, useEffect, useRef, useState } from "react";
import { BGM_ASSET_PATHS } from "../game/assetPaths";
import { loadAudioSettings, saveAudioSettings } from "./audioSettings";

export type BgmScreen = "start" | "lobby" | "battle" | "result";

type BgmTrack = "menu" | "battle" | "result";

const BGM_VOLUME = 0.5;
const FADE_DURATION_MS = 300;
const MAX_PLAY_RETRIES = 3;

const TRACK_BY_SCREEN: Record<BgmScreen, BgmTrack> = {
  start: "menu",
  lobby: "menu",
  battle: "battle",
  result: "result"
};

const TRACK_PATHS: Record<BgmTrack, string> = {
  menu: BGM_ASSET_PATHS.menu,
  battle: BGM_ASSET_PATHS.battle,
  result: BGM_ASSET_PATHS.result
};

type AudioByTrack = Record<BgmTrack, HTMLAudioElement>;

function getErrorName(error: unknown): string {
  if (typeof error === "object" && error !== null && "name" in error) {
    return String(error.name);
  }

  return "UnknownError";
}

function reportPlaybackError(track: BgmTrack, error: unknown): void {
  const errorName = getErrorName(error);

  if (errorName === "AbortError") {
    return;
  }

  if (errorName === "NotAllowedError") {
    console.warn(`[BGM] ${track} playback is waiting for another user gesture.`);
    return;
  }

  if (errorName === "NotSupportedError") {
    console.error(`[BGM] ${track} could not be decoded or loaded.`, error);
    return;
  }

  console.error(`[BGM] ${track} playback failed.`, error);
}

export interface UseBgmResult {
  bgmEnabled: boolean;
  toggleBgm: () => void;
  unlockBgm: () => void;
}

export function useBgm(screen: BgmScreen): UseBgmResult {
  const [bgmEnabled, setBgmEnabled] = useState(
    () => loadAudioSettings().audio.bgmEnabled
  );
  const enabledRef = useRef(bgmEnabled);
  const unlockedRef = useRef(false);
  const visibleRef = useRef(
    typeof document === "undefined" || document.visibilityState !== "hidden"
  );
  const initialScreenRef = useRef(screen);
  const screenTrackRef = useRef<BgmTrack>(TRACK_BY_SCREEN[screen]);
  const activeTrackRef = useRef<BgmTrack>(TRACK_BY_SCREEN[screen]);
  const audioByTrackRef = useRef<AudioByTrack | null>(null);
  const operationGenerationRef = useRef(0);
  const retryCountRef = useRef(0);
  const retryPendingRef = useRef(false);
  const resultEndedRef = useRef(false);

  const shouldPlay = useCallback(
    () => enabledRef.current && unlockedRef.current && visibleRef.current,
    []
  );

  const fadeAudio = useCallback(
    (
      audio: HTMLAudioElement,
      targetVolume: number,
      generation: number
    ): Promise<boolean> => {
      const startVolume = audio.volume;
      if (Math.abs(startVolume - targetVolume) < 0.001) {
        audio.volume = targetVolume;
        return Promise.resolve(operationGenerationRef.current === generation);
      }

      return new Promise((resolve) => {
        const startTime = performance.now();

        const updateVolume = (now: number) => {
          if (operationGenerationRef.current !== generation) {
            resolve(false);
            return;
          }

          const progress = Math.max(0, Math.min((now - startTime) / FADE_DURATION_MS, 1));
          audio.volume = startVolume + (targetVolume - startVolume) * progress;

          if (progress >= 1) {
            resolve(true);
            return;
          }

          window.requestAnimationFrame(updateVolume);
        };

        window.requestAnimationFrame(updateVolume);
      });
    },
    []
  );

  const pauseOtherTracks = useCallback((trackToKeep: BgmTrack) => {
    const audioByTrack = audioByTrackRef.current;
    if (!audioByTrack) {
      return;
    }

    for (const track of Object.keys(audioByTrack) as BgmTrack[]) {
      if (track !== trackToKeep) {
        audioByTrack[track].pause();
        audioByTrack[track].volume = BGM_VOLUME;
      }
    }
  }, []);

  const attemptPlay = useCallback(
    async (track: BgmTrack, generation: number): Promise<boolean> => {
      const audio = audioByTrackRef.current?.[track];
      if (!audio || operationGenerationRef.current !== generation) {
        return false;
      }

      if (track === "result" && resultEndedRef.current) {
        return false;
      }

      try {
        await audio.play();
        if (operationGenerationRef.current !== generation) {
          return false;
        }

        retryCountRef.current = 0;
        retryPendingRef.current = false;
        return true;
      } catch (error) {
        reportPlaybackError(track, error);
        const errorName = getErrorName(error);

        if (
          errorName !== "AbortError" &&
          errorName !== "NotSupportedError" &&
          retryCountRef.current < MAX_PLAY_RETRIES
        ) {
          retryCountRef.current += 1;
          retryPendingRef.current = true;
        } else {
          retryPendingRef.current = false;
        }

        return false;
      }
    },
    []
  );

  const resumeDesiredTrack = useCallback(async () => {
    const audioByTrack = audioByTrackRef.current;
    const track = screenTrackRef.current;
    if (!audioByTrack || !shouldPlay()) {
      return;
    }

    if (track === "result" && resultEndedRef.current) {
      return;
    }

    pauseOtherTracks(track);
    activeTrackRef.current = track;

    const audio = audioByTrack[track];
    if (!audio.paused) {
      retryCountRef.current = 0;
      retryPendingRef.current = false;
      return;
    }

    const generation = ++operationGenerationRef.current;
    audio.volume = 0;
    const didPlay = await attemptPlay(track, generation);
    if (didPlay) {
      await fadeAudio(audio, BGM_VOLUME, generation);
    }
  }, [attemptPlay, fadeAudio, pauseOtherTracks, shouldPlay]);

  const stopActiveTrack = useCallback(async () => {
    const audioByTrack = audioByTrackRef.current;
    if (!audioByTrack) {
      return;
    }

    const generation = ++operationGenerationRef.current;
    retryPendingRef.current = false;
    const activeAudio = audioByTrack[activeTrackRef.current];
    const didFade = activeAudio.paused
      ? true
      : await fadeAudio(activeAudio, 0, generation);

    if (!didFade || operationGenerationRef.current !== generation) {
      return;
    }

    for (const audio of Object.values(audioByTrack)) {
      audio.pause();
      audio.volume = BGM_VOLUME;
    }
  }, [fadeAudio]);

  const stagePreload = useCallback((currentScreen: BgmScreen) => {
    const audioByTrack = audioByTrackRef.current;
    if (!audioByTrack) {
      return;
    }

    const tracksToPreload: BgmTrack[] =
      currentScreen === "start"
        ? ["menu"]
        : currentScreen === "lobby"
          ? ["menu", "battle"]
          : currentScreen === "battle"
            ? ["battle", "result"]
            : ["result"];

    for (const track of tracksToPreload) {
      const audio = audioByTrack[track];
      if (audio.preload !== "auto") {
        audio.preload = "auto";
        audio.load();
      }
    }
  }, []);

  const transitionToScreen = useCallback(
    async (nextScreen: BgmScreen) => {
      const audioByTrack = audioByTrackRef.current;
      if (!audioByTrack) {
        return;
      }

      stagePreload(nextScreen);
      const nextTrack = TRACK_BY_SCREEN[nextScreen];
      const previousTrack = activeTrackRef.current;
      screenTrackRef.current = nextTrack;

      if (nextTrack === previousTrack) {
        return;
      }

      const generation = ++operationGenerationRef.current;
      const previousAudio = audioByTrack[previousTrack];
      if (!previousAudio.paused) {
        const didFade = await fadeAudio(previousAudio, 0, generation);
        if (!didFade || operationGenerationRef.current !== generation) {
          return;
        }
      }

      previousAudio.pause();
      previousAudio.volume = BGM_VOLUME;

      const nextAudio = audioByTrack[nextTrack];
      nextAudio.pause();
      nextAudio.currentTime = 0;
      nextAudio.volume = 0;
      activeTrackRef.current = nextTrack;
      retryCountRef.current = 0;
      retryPendingRef.current = false;

      if (nextTrack === "result") {
        resultEndedRef.current = false;
      }

      if (!shouldPlay()) {
        nextAudio.volume = BGM_VOLUME;
        return;
      }

      const didPlay = await attemptPlay(nextTrack, generation);
      if (didPlay) {
        await fadeAudio(nextAudio, BGM_VOLUME, generation);
      }
    },
    [attemptPlay, fadeAudio, shouldPlay, stagePreload]
  );

  useEffect(() => {
    const createAudio = (track: BgmTrack): HTMLAudioElement => {
      const audio = new Audio();
      audio.preload = "none";
      audio.src = TRACK_PATHS[track];
      audio.loop = track !== "result";
      audio.volume = BGM_VOLUME;
      return audio;
    };

    const audioByTrack: AudioByTrack = {
      menu: createAudio("menu"),
      battle: createAudio("battle"),
      result: createAudio("result")
    };
    audioByTrackRef.current = audioByTrack;
    activeTrackRef.current = TRACK_BY_SCREEN[initialScreenRef.current];
    screenTrackRef.current = TRACK_BY_SCREEN[initialScreenRef.current];

    const handleResultEnded = () => {
      resultEndedRef.current = true;
      audioByTrack.result.volume = BGM_VOLUME;
    };
    const handleAudioError = (track: BgmTrack) => () => {
      console.error(`[BGM] ${track} audio asset failed to load.`);
    };
    const errorHandlers = {
      menu: handleAudioError("menu"),
      battle: handleAudioError("battle"),
      result: handleAudioError("result")
    };

    audioByTrack.result.addEventListener("ended", handleResultEnded);
    for (const track of Object.keys(audioByTrack) as BgmTrack[]) {
      audioByTrack[track].addEventListener("error", errorHandlers[track]);
    }

    const handleVisibilityChange = () => {
      visibleRef.current = document.visibilityState !== "hidden";
      if (!visibleRef.current) {
        operationGenerationRef.current += 1;
        for (const audio of Object.values(audioByTrack)) {
          audio.pause();
          audio.volume = BGM_VOLUME;
        }
        return;
      }

      if (shouldPlay()) {
        void resumeDesiredTrack();
      }
    };

    const retryOnGesture = () => {
      if (!retryPendingRef.current || !enabledRef.current) {
        return;
      }

      unlockedRef.current = true;
      void resumeDesiredTrack();
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    document.addEventListener("pointerdown", retryOnGesture, true);
    document.addEventListener("keydown", retryOnGesture, true);
    stagePreload(initialScreenRef.current);

    return () => {
      operationGenerationRef.current += 1;
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      document.removeEventListener("pointerdown", retryOnGesture, true);
      document.removeEventListener("keydown", retryOnGesture, true);
      audioByTrack.result.removeEventListener("ended", handleResultEnded);
      for (const track of Object.keys(audioByTrack) as BgmTrack[]) {
        audioByTrack[track].removeEventListener("error", errorHandlers[track]);
        audioByTrack[track].pause();
        audioByTrack[track].removeAttribute("src");
        audioByTrack[track].load();
      }
      audioByTrackRef.current = null;
    };
  }, [resumeDesiredTrack, shouldPlay, stagePreload]);

  useEffect(() => {
    void transitionToScreen(screen);
  }, [screen, transitionToScreen]);

  const toggleBgm = useCallback(() => {
    const nextEnabled = !enabledRef.current;
    enabledRef.current = nextEnabled;
    setBgmEnabled(nextEnabled);
    saveAudioSettings({ audio: { bgmEnabled: nextEnabled } });

    if (nextEnabled) {
      unlockedRef.current = true;
      void resumeDesiredTrack();
    } else {
      void stopActiveTrack();
    }
  }, [resumeDesiredTrack, stopActiveTrack]);

  const unlockBgm = useCallback(() => {
    unlockedRef.current = true;
    if (enabledRef.current) {
      void resumeDesiredTrack();
    }
  }, [resumeDesiredTrack]);

  return {
    bgmEnabled,
    toggleBgm,
    unlockBgm
  };
}
