import type { Action } from "./domain.js";
import type { BeatState } from "./beat.js";
import { getCpuCandidateActions as sharedCandidates } from "../../../shared/game.js";

export interface CpuContext {
  cpuEnergy: number;
  playerEnergy: number;
}

export interface CpuDecision {
  action: Action;
  candidates: Action[];
}

export function shouldCpuDecideAtBeat(beatState: BeatState): boolean {
  return beatState.beatIndex === 3;
}

export function getCpuCandidateActions(context: CpuContext): Action[] {
  return sharedCandidates(context.cpuEnergy, context.playerEnergy);
}

export function pickUniformCandidate(
  candidates: Action[],
  randomValue: number
): Action {
  const safeRandom = Math.min(Math.max(randomValue, 0), 0.999999999);
  const index = Math.floor(safeRandom * candidates.length);
  return candidates[index] ?? candidates[candidates.length - 1];
}

export function decideCpuAction(
  context: CpuContext,
  randomFn: () => number = Math.random
): CpuDecision {
  const candidates = getCpuCandidateActions(context);
  const action = pickUniformCandidate(candidates, randomFn());
  return { action, candidates };
}
