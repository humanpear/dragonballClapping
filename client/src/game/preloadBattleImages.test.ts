import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getBattlePreloadImagePaths, IMAGE_ASSET_PATHS } from "./assetPaths";

class MockImage {
  static instances: MockImage[] = [];
  src = "";
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  decode = vi.fn(() => Promise.resolve());
  constructor() { MockImage.instances.push(this); }
}

describe("battle image preload", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    MockImage.instances = [];
    vi.stubGlobal("Image", MockImage);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("loads only the current viewport's background and deduplicates shared poses", async () => {
    const { preloadBattleImages } = await import("./preloadBattleImages");
    const pending = preloadBattleImages(true);
    const requested = MockImage.instances.map((image) => image.src);
    expect(requested).toContain(IMAGE_ASSET_PATHS.battle.backgroundMobile);
    expect(requested).not.toContain(IMAGE_ASSET_PATHS.battle.backgroundDesktop);
    expect(new Set(requested).size).toBe(requested.length);
    expect(requested).not.toContain("/images/battle/player-actions/player-beat2-mobile.png");
    for (const image of MockImage.instances) image.onload?.();
    await pending;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not request the mobile background or control artwork for desktop", () => {
    const paths = getBattlePreloadImagePaths(false);
    expect(paths).toContain(IMAGE_ASSET_PATHS.battle.backgroundDesktop);
    expect(paths).not.toContain(IMAGE_ASSET_PATHS.battle.backgroundMobile);
    expect(paths).not.toContain(IMAGE_ASSET_PATHS.battle.mobileIconsGroup);
  });

  it("deduplicates simultaneous calls and reuses successfully decoded images", async () => {
    const { preloadBattleImages } = await import("./preloadBattleImages");
    const first = preloadBattleImages();
    const count = MockImage.instances.length;
    const second = preloadBattleImages();
    expect(MockImage.instances).toHaveLength(count);
    for (const image of MockImage.instances) image.onload?.();
    await Promise.all([first, second]);
    await preloadBattleImages();
    expect(MockImage.instances).toHaveLength(count);
  });

  it("unblocks entry after four seconds and retries a stalled request next time", async () => {
    const { preloadBattleImages } = await import("./preloadBattleImages");
    let done = false;
    const pending = preloadBattleImages().then(() => { done = true; });
    const count = MockImage.instances.length;
    await vi.advanceTimersByTimeAsync(3999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(done).toBe(true);
    const retry = preloadBattleImages();
    expect(MockImage.instances).toHaveLength(count * 2);
    for (const image of MockImage.instances.slice(count)) image.onload?.();
    await retry;
  });

  it("treats failed files as recoverable and times out a stuck decoder", async () => {
    const { preloadBattleImages } = await import("./preloadBattleImages");
    const first = preloadBattleImages();
    const [bad, stuck, ...good] = MockImage.instances;
    bad.onerror?.();
    stuck.decode.mockImplementation(() => new Promise(() => undefined));
    stuck.onload?.();
    for (const image of good) image.onload?.();
    await vi.advanceTimersByTimeAsync(4000);
    await first;
    const count = MockImage.instances.length;
    const retry = preloadBattleImages();
    expect(MockImage.instances).toHaveLength(count + 2);
    for (const image of MockImage.instances.slice(count)) image.onload?.();
    await retry;
  });
});
