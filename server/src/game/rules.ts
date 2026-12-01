import type { Action } from "./domain.js";
import { resolveTurnOutcome } from "../../../shared/game.js";

export type DuelOutcome = "left" | "right" | "draw";

export interface ActionResolution {
  leftAction: Action;
  rightAction: Action;
  outcome: DuelOutcome;
}

export function invertOutcome(outcome: DuelOutcome): DuelOutcome {
  if (outcome === "draw") {
    return "draw";
  }

  return outcome === "left" ? "right" : "left";
}

export function resolveAction(leftAction: Action, rightAction: Action): ActionResolution {
  const result = resolveTurnOutcome(leftAction, rightAction);
  return { leftAction, rightAction, outcome: result === "player" ? "left" : result === "cpu" ? "right" : "draw" };
}
