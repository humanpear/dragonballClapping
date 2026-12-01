export const ACTIONS = ["ki", "attack", "guard", "kamehameha", "teleport"] as const;
export type Action = (typeof ACTIONS)[number];

export type TurnOutcome = "player" | "cpu" | "draw";

/** Shared by the local CPU game and the authoritative online server. */
export const TURN_TIMING_RULES = {
  beatsPerTurn: 4,
  initialBeatDurationMs: 1000,
  beatDurationDecayPerTurnMs: 35,
  minBeatDurationMs: 550,
  roundResetBeatDurationMs: 1000
} as const;
export const TOUCH_DEBOUNCE_MS = 120;

export function isAction(value: unknown): value is Action {
  return typeof value === "string" && (ACTIONS as readonly string[]).includes(value);
}

export const ACTION_COST: Record<Action, number> = {
  ki: 0,
  attack: 1,
  guard: 0,
  kamehameha: 2,
  teleport: 1
};

const TURN_BASE_RULES: Record<string, "left" | "right" | "draw"> = {
  "ki|ki": "draw",
  "ki|attack": "right",
  "ki|kamehameha": "right",
  "ki|guard": "draw",
  "ki|teleport": "draw",
  "attack|attack": "draw",
  "attack|kamehameha": "right",
  "attack|guard": "draw",
  "attack|teleport": "draw",
  "kamehameha|kamehameha": "draw",
  "kamehameha|guard": "left",
  "kamehameha|teleport": "draw",
  "guard|guard": "draw",
  "guard|teleport": "draw",
  "teleport|teleport": "draw"
};

function invert(result: "left" | "right" | "draw"): "left" | "right" | "draw" {
  if (result === "draw") {
    return "draw";
  }

  return result === "left" ? "right" : "left";
}

function normalizeEnergy(energy: number): number {
  if (!Number.isFinite(energy)) {
    return 0;
  }

  return Math.max(0, Math.trunc(energy));
}

export function canAffordAction(energy: number, action: Action): boolean {
  return normalizeEnergy(energy) >= ACTION_COST[action];
}

export function confirmActionByEnergy(requestedAction: Action, energy: number): Action {
  if (!canAffordAction(energy, requestedAction)) {
    return "ki";
  }

  return requestedAction;
}

export function applyActionEnergy(action: Action, energy: number): number {
  const normalizedEnergy = normalizeEnergy(energy);
  if (action === "ki") {
    return normalizedEnergy + 1;
  }

  return Math.max(0, normalizedEnergy - ACTION_COST[action]);
}

export function resolveTurnOutcome(playerAction: Action, cpuAction: Action): TurnOutcome {
  const directKey = `${playerAction}|${cpuAction}`;
  const direct = TURN_BASE_RULES[directKey];
  const result = direct ?? invert(TURN_BASE_RULES[`${cpuAction}|${playerAction}`] ?? "draw");

  if (result === "draw") {
    return "draw";
  }

  return result === "left" ? "player" : "cpu";
}

export function getCpuCandidateActions(cpuEnergy: number, playerEnergy: number): Action[] {
  const normalizedCpuEnergy = normalizeEnergy(cpuEnergy);
  const normalizedPlayerEnergy = normalizeEnergy(playerEnergy);

  if (normalizedCpuEnergy >= 2 && normalizedPlayerEnergy >= 2) {
    return ["ki", "guard", "attack", "kamehameha", "teleport"];
  }

  if (normalizedCpuEnergy >= 2 && normalizedPlayerEnergy >= 1) {
    return ["ki", "guard", "attack", "kamehameha"];
  }

  if (normalizedCpuEnergy >= 2 && normalizedPlayerEnergy === 0) {
    // A charged CPU can break a zero-energy opponent's otherwise endless guard.
    return ["ki", "attack", "kamehameha"];
  }

  if (normalizedCpuEnergy >= 1 && normalizedPlayerEnergy >= 1) {
    return ["ki", "guard", "attack"];
  }

  if (normalizedCpuEnergy >= 1 && normalizedPlayerEnergy === 0) {
    return ["ki", "attack"];
  }

  if (normalizedCpuEnergy === 0 && normalizedPlayerEnergy >= 1) {
    return ["ki", "guard"];
  }

  return ["ki"];
}

export function decideCpuAction(cpuEnergy: number, playerEnergy: number, random: () => number = Math.random): Action {
  const candidates = getCpuCandidateActions(cpuEnergy, playerEnergy);
  const sample = random();
  const safeSample = Number.isFinite(sample) ? Math.max(0, Math.min(sample, 1 - Number.EPSILON)) : 0;
  const randomIndex = Math.floor(safeSample * candidates.length);
  return candidates[randomIndex] ?? candidates[0];
}

export function getBeatDurationForTurn(turn: number): number {
  const normalizedTurn = Number.isFinite(turn) ? Math.max(1, Math.trunc(turn)) : 1;
  const duration = TURN_TIMING_RULES.initialBeatDurationMs -
    (normalizedTurn - 1) * TURN_TIMING_RULES.beatDurationDecayPerTurnMs;
  return Math.max(TURN_TIMING_RULES.minBeatDurationMs, duration);
}

export function getEnabledActionsByEnergy(energy: number): Action[] {
  const normalizedEnergy = normalizeEnergy(energy);
  if (normalizedEnergy >= 2) {
    return [...ACTIONS];
  }

  if (normalizedEnergy >= 1) {
    return ["ki", "attack", "guard", "teleport"];
  }

  return ["ki", "guard"];
}

export type BeatIndex = 1 | 2 | 3 | 4;
export type SlotState = "empty" | "win" | "lose";
export type MatchWinner = "player" | "cpu" | null;

export interface BattleState {
  roundNumber: number;
  turnNumber: number;
  beatIndex: BeatIndex;
  beatDurationMs: number;
  playerEnergy: number;
  cpuEnergy: number;
  lockedPlayerAction: Action | null;
  lockedCpuAction: Action | null;
  playerDisplayAction: Action | null;
  cpuDisplayAction: Action | null;
  turnOutcome: TurnOutcome | null;
  playerWins: number;
  cpuWins: number;
  playerSlots: SlotState[];
  cpuSlots: SlotState[];
  isRoundIntro: boolean;
  roundIntroLabel: string;
  matchWinner: MatchWinner;
}

export const ROUND_INTRO_DURATION_MS = 1200;
export const MATCH_WINS_TO_END = 3;

export function createInitialBattleState(): BattleState {
  return {
    roundNumber: 1,
    turnNumber: 1,
    beatIndex: 1,
    beatDurationMs: getBeatDurationForTurn(1),
    playerEnergy: 0,
    cpuEnergy: 0,
    lockedPlayerAction: null,
    lockedCpuAction: null,
    playerDisplayAction: null,
    cpuDisplayAction: null,
    turnOutcome: null,
    playerWins: 0,
    cpuWins: 0,
    playerSlots: ["empty", "empty", "empty"],
    cpuSlots: ["empty", "empty", "empty"],
    isRoundIntro: true,
    roundIntroLabel: "ROUND 1",
    matchWinner: null
  };
}

export function getRoundSlots(wins: number): SlotState[] {
  return Array.from({ length: MATCH_WINS_TO_END }, (_, index) => index < wins ? "win" : "empty");
}

/** The phase keeps ticking even after the local player's selection is fixed. */
export function isBattleInputOpen(state: BattleState): boolean {
  return !state.isRoundIntro && !state.matchWinner && state.beatIndex <= 2;
}

/** The transport checks the turn ID and deadline; this enforces first-write-wins. */
export function lockPlayerAction(state: BattleState, requested: unknown): BattleState {
  if (!isBattleInputOpen(state) || state.lockedPlayerAction || !isAction(requested)) return state;
  return { ...state, lockedPlayerAction: requested };
}

export function advanceBattleState(state: BattleState, opponentAction?: Action): BattleState {
  if (state.matchWinner) return state;
  if (state.isRoundIntro) {
    return {
      ...state,
      isRoundIntro: false,
      beatIndex: 1,
      turnOutcome: null,
      lockedPlayerAction: null,
      lockedCpuAction: null,
      playerDisplayAction: null,
      cpuDisplayAction: null
    };
  }

  if (state.beatIndex === 1) {
    return { ...state, beatIndex: 2 };
  }

  if (state.beatIndex === 2) {
    const requestedPlayerAction = state.lockedPlayerAction ?? "ki";
    const confirmedPlayerAction = confirmActionByEnergy(
      requestedPlayerAction,
      state.playerEnergy
    );

    const requestedCpuAction = opponentAction ?? state.lockedCpuAction ?? decideCpuAction(state.cpuEnergy, state.playerEnergy);
    const confirmedCpuAction = confirmActionByEnergy(requestedCpuAction, state.cpuEnergy);

    return {
      ...state,
      beatIndex: 3,
      lockedPlayerAction: confirmedPlayerAction,
      lockedCpuAction: confirmedCpuAction,
      playerDisplayAction: confirmedPlayerAction,
      cpuDisplayAction: confirmedCpuAction,
      playerEnergy: applyActionEnergy(confirmedPlayerAction, state.playerEnergy),
      cpuEnergy: applyActionEnergy(confirmedCpuAction, state.cpuEnergy)
    };
  }

  if (state.beatIndex === 3) {
    const playerAction = state.playerDisplayAction ?? "ki";
    const cpuAction = state.cpuDisplayAction ?? "ki";

    return {
      ...state,
      beatIndex: 4,
      turnOutcome: resolveTurnOutcome(playerAction, cpuAction)
    };
  }

  if (state.turnOutcome === "draw" || state.turnOutcome === null) {
    const nextTurn = state.turnNumber + 1;
    return {
      ...state,
      turnNumber: nextTurn,
      beatIndex: 1,
      beatDurationMs: getBeatDurationForTurn(nextTurn),
      lockedPlayerAction: null,
      lockedCpuAction: null,
      playerDisplayAction: null,
      cpuDisplayAction: null,
      turnOutcome: null
    };
  }

  const nextPlayerWins =
    state.turnOutcome === "player" ? state.playerWins + 1 : state.playerWins;
  const nextCpuWins = state.turnOutcome === "cpu" ? state.cpuWins + 1 : state.cpuWins;

  const nextSlots = {
    playerSlots: getRoundSlots(nextPlayerWins),
    cpuSlots: getRoundSlots(nextCpuWins)
  };

  const matchWinner: MatchWinner =
    nextPlayerWins >= MATCH_WINS_TO_END
      ? "player"
      : nextCpuWins >= MATCH_WINS_TO_END
        ? "cpu"
        : null;

  if (matchWinner) {
    return {
      ...state,
      playerWins: nextPlayerWins,
      cpuWins: nextCpuWins,
      playerSlots: nextSlots.playerSlots,
      cpuSlots: nextSlots.cpuSlots,
      matchWinner
    };
  }

  const nextRound = state.roundNumber + 1;
  return {
    ...state,
    roundNumber: nextRound,
    turnNumber: 1,
    beatIndex: 1,
    beatDurationMs: getBeatDurationForTurn(1),
    playerEnergy: 0,
    cpuEnergy: 0,
    lockedPlayerAction: null,
    lockedCpuAction: null,
    playerDisplayAction: null,
    cpuDisplayAction: null,
    turnOutcome: null,
    playerWins: nextPlayerWins,
    cpuWins: nextCpuWins,
    playerSlots: nextSlots.playerSlots,
    cpuSlots: nextSlots.cpuSlots,
    isRoundIntro: true,
    roundIntroLabel: `ROUND ${nextRound}`
  };
}

/** Outcome-specific feedback, without a second explanation of the action reveal. */
export function getTurnFeedback(state: BattleState): string {
  if (state.beatIndex !== 4 || !state.turnOutcome) return "";
  if (state.turnOutcome === "player") return "명중";
  if (state.turnOutcome === "cpu") return "피격";
  const actions = [state.playerDisplayAction, state.cpuDisplayAction];
  if (actions.includes("teleport") && (actions.includes("attack") || actions.includes("kamehameha"))) return "회피";
  if (actions.includes("guard") && actions.includes("attack")) return "가드";
  if (actions.includes("ki")) return "충전";
  if (state.playerDisplayAction === state.cpuDisplayAction && actions.some((action) => action === "attack" || action === "kamehameha")) return "상쇄";
  return "대치";
}
