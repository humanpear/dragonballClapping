import { useCallback, useEffect, useRef, useState } from "react";
import { advanceBattleState, createInitialBattleState, ROUND_INTRO_DURATION_MS, type BattleState } from "../game/battleState";
import { canAffordAction, type Action } from "../game/core";

interface LocalMatch {
  battle: BattleState;
  phaseStartedAt: number;
  deadline: number;
  paused: boolean;
}

function initial(now: number): LocalMatch {
  return { battle: createInitialBattleState(), phaseStartedAt: now, deadline: now + ROUND_INTRO_DURATION_MS, paused: false };
}

/** Inputs update battle state; only phase transitions update the clock. */
export function useCpuMatch(active: boolean) {
  const [match, setMatch] = useState(() => initial(Date.now()));
  const current = useRef(match);
  const hiddenAt = useRef<number | null>(null);
  const lastInputAt = useRef(-Infinity);
  const publish = useCallback((next: LocalMatch) => {
    current.current = next;
    setMatch(next);
  }, []);

  const advanceTo = useCallback((now: number) => {
    let next = current.current;
    if (next.paused) return next;
    while (!next.battle.matchWinner && now > next.deadline) {
      const phaseStartedAt = next.deadline;
      const battle = advanceBattleState(next.battle);
      next = { battle, phaseStartedAt, deadline: phaseStartedAt + (battle.isRoundIntro ? ROUND_INTRO_DURATION_MS : battle.beatDurationMs), paused: false };
    }
    if (next !== current.current) publish(next);
    return next;
  }, [publish]);

  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => advanceTo(Date.now()), 16);
    const onVisibility = () => {
      const now = Date.now();
      if (document.hidden && hiddenAt.current === null) {
        advanceTo(now);
        hiddenAt.current = now;
        publish({ ...current.current, paused: true });
      } else if (!document.hidden && hiddenAt.current !== null) {
        const elapsed = now - hiddenAt.current;
        hiddenAt.current = null;
        publish({ ...current.current, phaseStartedAt: current.current.phaseStartedAt + elapsed, deadline: current.current.deadline + elapsed, paused: false });
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    onVisibility();
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [active, advanceTo, publish]);

  const start = useCallback(() => {
    hiddenAt.current = null;
    lastInputAt.current = -Infinity;
    publish(initial(Date.now()));
  }, [publish]);

  const select = useCallback((action: Action) => {
    if (!active) return;
    const now = Date.now();
    const state = advanceTo(now);
    const b = state.battle;
    if (state.paused || b.matchWinner || b.isRoundIntro || b.beatIndex > 2 || b.lockedPlayerAction || !canAffordAction(b.playerEnergy, action) || now - lastInputAt.current < 120) return;
    lastInputAt.current = now;
    publish({ ...state, battle: { ...b, lockedPlayerAction: action } });
  }, [active, advanceTo, publish]);

  const inputDeadline = match.battle.beatIndex === 1
    ? match.deadline + match.battle.beatDurationMs
    : match.deadline;
  return { ...match, inputDeadline, start, select };
}
