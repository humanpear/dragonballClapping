import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { StrictMode, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUDIO_SETTINGS_STORAGE_KEY } from "./audioSettings";
import { BGM_ASSET_PATHS } from "../game/assetPaths";
import { useBgm, type BgmScreen } from "./useBgm";

class MockAudio extends EventTarget {
  static instances: MockAudio[] = [];
  static nextPlayError: unknown = null;

  src: string;
  preload = "";
  loop = false;
  volume = 1;
  currentTime = 0;
  paused = true;
  readyState = 0;
  play = vi.fn(() => {
    if (MockAudio.nextPlayError) {
      const error = MockAudio.nextPlayError;
      MockAudio.nextPlayError = null;
      return Promise.reject(error);
    }

    this.paused = false;
    return Promise.resolve();
  });
  pause = vi.fn(() => {
    this.paused = true;
  });
  load = vi.fn();
  removeAttribute = vi.fn((name: string) => {
    if (name === "src") {
      this.src = "";
    }
  });

  constructor(src = "") {
    super();
    this.src = src;
    MockAudio.instances.push(this);
  }
}

function getAudio(track: "menu" | "battle" | "result"): MockAudio {
  // Menu and result intentionally share a file but have independent playback lifetimes.
  const trackIndex = { menu: 0, battle: 1, result: 2 }[track];
  const audio = MockAudio.instances.at(-(3 - trackIndex));
  if (!audio) {
    throw new Error(`Missing mocked audio for ${track}`);
  }
  expect(audio.src).toBe(BGM_ASSET_PATHS[track]);

  return audio;
}

describe("useBgm", () => {
  beforeEach(() => {
    MockAudio.instances = [];
    MockAudio.nextPlayError = null;
    window.localStorage.clear();
    vi.stubGlobal("Audio", MockAudio);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(performance.now() + 1_000);
      return 1;
    });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("creates three fixed tracks and stages preload", () => {
    const { unmount } = renderHook(() => useBgm("start"));

    expect(MockAudio.instances).toHaveLength(3);
    expect(getAudio("menu").preload).toBe("auto");
    expect(getAudio("battle").preload).toBe("none");
    expect(getAudio("result").preload).toBe("none");
    expect(getAudio("menu").loop).toBe(true);
    expect(getAudio("battle").loop).toBe(true);
    expect(getAudio("result").loop).toBe(false);

    unmount();
    expect(MockAudio.instances.every((audio) => audio.pause.mock.calls.length > 0)).toBe(true);
  });

  it("cleans up audio safely across Strict Mode remounts", () => {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <StrictMode>{children}</StrictMode>
    );
    const firstRender = renderHook(() => useBgm("start"), { wrapper });

    expect(MockAudio.instances).toHaveLength(3);
    firstRender.unmount();
    expect(MockAudio.instances.every((audio) => audio.src === "")).toBe(true);
    expect(
      MockAudio.instances.every((audio) => audio.pause.mock.calls.length > 0)
    ).toBe(true);

    const secondRender = renderHook(() => useBgm("start"), { wrapper });
    expect(MockAudio.instances).toHaveLength(6);
    secondRender.unmount();
    expect(MockAudio.instances.slice(3).every((audio) => audio.src === "")).toBe(true);
  });

  it("starts menu music on unlock and changes tracks by screen", async () => {
    let screen: BgmScreen = "start";
    const { result, rerender } = renderHook(() => useBgm(screen));

    expect(getAudio("menu").play).not.toHaveBeenCalled();
    act(() => result.current.unlockBgm());
    await waitFor(() => expect(getAudio("menu").play).toHaveBeenCalledTimes(1));

    screen = "lobby";
    rerender();
    expect(getAudio("battle").preload).toBe("auto");
    expect(getAudio("menu").play).toHaveBeenCalledTimes(1);

    screen = "battle";
    rerender();
    await waitFor(() => expect(getAudio("battle").play).toHaveBeenCalledTimes(1));
    expect(getAudio("result").preload).toBe("auto");
    expect(getAudio("menu").pause).toHaveBeenCalled();
  });

  it("persists mute and resumes the same position on the same screen", async () => {
    const { result } = renderHook(() => useBgm("start"));
    const menuAudio = getAudio("menu");

    act(() => result.current.unlockBgm());
    await waitFor(() => expect(menuAudio.play).toHaveBeenCalledTimes(1));
    menuAudio.currentTime = 12;

    act(() => result.current.toggleBgm());
    await waitFor(() => expect(menuAudio.paused).toBe(true));
    expect(result.current.bgmEnabled).toBe(false);
    expect(JSON.parse(localStorage.getItem(AUDIO_SETTINGS_STORAGE_KEY) ?? "null"))
      .toEqual({ audio: { bgmEnabled: false } });

    act(() => result.current.toggleBgm());
    await waitFor(() => expect(menuAudio.play).toHaveBeenCalledTimes(2));
    expect(menuAudio.currentTime).toBe(12);
  });

  it("keeps fade volume valid when the first frame predates the fade start", async () => {
    vi.spyOn(performance, "now").mockReturnValue(10_000);
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    const { result } = renderHook(() => useBgm("start"));

    act(() => result.current.unlockBgm());
    await waitFor(() => expect(frames).toHaveLength(1));
    act(() => frames.shift()!(9_900));
    expect(getAudio("menu").volume).toBe(0);

    act(() => frames.shift()!(11_000));
    expect(getAudio("menu").volume).toBeGreaterThan(0);
    expect(getAudio("menu").volume).toBeLessThanOrEqual(1);
  });

  it("starts the current scene from the beginning after a muted scene change", async () => {
    let screen: BgmScreen = "start";
    const { result, rerender } = renderHook(() => useBgm(screen));

    act(() => result.current.toggleBgm());
    const battleAudio = getAudio("battle");
    battleAudio.currentTime = 27;

    screen = "battle";
    rerender();
    await waitFor(() => expect(battleAudio.currentTime).toBe(0));
    expect(battleAudio.play).not.toHaveBeenCalled();

    act(() => result.current.toggleBgm());
    await waitFor(() => expect(battleAudio.play).toHaveBeenCalledTimes(1));
  });

  it("does not restart the one-shot result track after it ends", async () => {
    let screen: BgmScreen = "start";
    const { result, rerender } = renderHook(() => useBgm(screen));
    act(() => result.current.unlockBgm());

    screen = "result";
    rerender();
    const resultAudio = getAudio("result");
    await waitFor(() => expect(resultAudio.play).toHaveBeenCalledTimes(1));

    resultAudio.paused = true;
    act(() => resultAudio.dispatchEvent(new Event("ended")));
    act(() => result.current.toggleBgm());
    act(() => result.current.toggleBgm());

    await Promise.resolve();
    expect(resultAudio.play).toHaveBeenCalledTimes(1);
  });

  it("retries a blocked play on the next gesture", async () => {
    MockAudio.nextPlayError = Object.assign(new Error("blocked"), {
      name: "NotAllowedError"
    });
    const { result } = renderHook(() => useBgm("start"));
    const menuAudio = getAudio("menu");
    act(() => result.current.unlockBgm());
    await waitFor(() => expect(menuAudio.play).toHaveBeenCalledTimes(1));

    act(() => document.dispatchEvent(new Event("pointerdown")));
    await waitFor(() => expect(menuAudio.play).toHaveBeenCalledTimes(2));
  });

  it("pauses in a hidden tab and resumes when it becomes visible", async () => {
    let visibilityState: DocumentVisibilityState = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(
      () => visibilityState
    );
    const { result } = renderHook(() => useBgm("start"));
    const menuAudio = getAudio("menu");

    act(() => result.current.unlockBgm());
    await waitFor(() => expect(menuAudio.play).toHaveBeenCalledTimes(1));

    visibilityState = "hidden";
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(menuAudio.paused).toBe(true);

    visibilityState = "visible";
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    await waitFor(() => expect(menuAudio.play).toHaveBeenCalledTimes(2));
  });
});
