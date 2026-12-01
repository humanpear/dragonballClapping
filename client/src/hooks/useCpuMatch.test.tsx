import { act, renderHook, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCpuMatch } from "./useCpuMatch";

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(0); Object.defineProperty(document, "hidden", { configurable: true, value: false }); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("CPU match clock and inputs", () => {
  it("does not extend either input beat when selecting an action", () => {
    const { result } = renderHook(() => useCpuMatch(true));
    act(() => vi.advanceTimersByTime(1220));
    const deadline = result.current.deadline;
    act(() => vi.advanceTimersByTime(650));
    act(() => result.current.select("ki"));
    expect(result.current.deadline).toBe(deadline);
    act(() => vi.advanceTimersByTime(350));
    expect(result.current.battle.beatIndex).toBe(2);
    expect(result.current.battle.lockedPlayerAction).toBe("ki");
    act(() => result.current.select("guard"));
    expect(result.current.battle.lockedPlayerAction).toBe("ki");
  });
  it("allows a late Beat2 choice without changing the reveal deadline", () => {
    const { result } = renderHook(() => useCpuMatch(true));
    act(() => vi.advanceTimersByTime(3100));
    const deadline = result.current.deadline;
    act(() => result.current.select("guard"));
    expect(result.current.deadline).toBe(deadline);
    act(() => vi.advanceTimersByTime(120));
    expect(result.current.battle.beatIndex).toBe(3);
    expect(result.current.battle.playerDisplayAction).toBe("guard");
  });
  it("rejects an unaffordable UI action and late input consistently", () => {
    const { result } = renderHook(() => useCpuMatch(true));
    act(() => vi.advanceTimersByTime(1220));
    act(() => result.current.select("attack"));
    expect(result.current.battle.lockedPlayerAction).toBeNull();
    act(() => vi.advanceTimersByTime(2020));
    expect(result.current.battle.playerDisplayAction).toBe("ki");
    act(() => result.current.select("guard"));
    expect(result.current.battle.playerDisplayAction).toBe("ki");
  });
  it("freezes a hidden CPU game and resumes the remaining beat", () => {
    const { result } = renderHook(() => useCpuMatch(true));
    act(() => vi.advanceTimersByTime(1600));
    const deadline = result.current.deadline;
    act(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    act(() => vi.advanceTimersByTime(12000));
    expect(result.current.battle.beatIndex).toBe(1);
    act(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: false });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(result.current.deadline).toBe(deadline + 12000);
    expect(result.current.paused).toBe(false);
  });
});
