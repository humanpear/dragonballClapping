import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ACTIONS,
  advanceBattleState,
  createInitialBattleState,
  decideCpuAction,
  getBeatDurationForTurn,
  getCpuCandidateActions,
  getEnabledActionsByEnergy,
  getTurnFeedback,
  isAction,
  isBattleInputOpen,
  lockPlayerAction,
  resolveTurnOutcome,
  type Action,
  type BattleState,
  type TurnOutcome
} from "../../../shared/game.js";

afterEach(() => vi.restoreAllMocks());

function begin(): BattleState {
  return advanceBattleState(createInitialBattleState());
}

function playTurn(state: BattleState, player: Action, opponent: Action): BattleState {
  let next = state.isRoundIntro ? advanceBattleState(state) : state;
  next = lockPlayerAction(next, player);
  for (let beat = 0; beat < 4; beat += 1) next = advanceBattleState(next, opponent);
  return next;
}

describe("shared action rules", () => {
  const expected: Record<Action, TurnOutcome[]> = {
    ki: ["draw", "cpu", "draw", "cpu", "draw"],
    attack: ["player", "draw", "draw", "cpu", "draw"],
    guard: ["draw", "draw", "draw", "cpu", "draw"],
    kamehameha: ["player", "player", "player", "draw", "draw"],
    teleport: ["draw", "draw", "draw", "draw", "draw"]
  };
  for (const player of ACTIONS) {
    for (const [index, opponent] of ACTIONS.entries()) {
      it(`${player} against ${opponent}`, () => {
        expect(resolveTurnOutcome(player, opponent)).toBe(expected[player][index]);
      });
    }
  }

  it("validates action values and energy availability", () => {
    for (const action of ACTIONS) expect(isAction(action)).toBe(true);
    for (const value of ["", "punch", "KI", null, 1, {}, []]) expect(isAction(value)).toBe(false);
    expect(getEnabledActionsByEnergy(0)).toEqual(["ki", "guard"]);
    expect(getEnabledActionsByEnergy(1)).toEqual(["ki", "attack", "guard", "teleport"]);
    expect(getEnabledActionsByEnergy(2)).toEqual(ACTIONS);
  });
});

describe("input and atomic reveal", () => {
  it("accepts the first valid action in either input beat without charging energy early", () => {
    const intro = createInitialBattleState();
    expect(lockPlayerAction(intro, "ki")).toBe(intro);
    const state = { ...begin(), playerEnergy: 2, cpuEnergy: 2 };
    expect(lockPlayerAction(state, "not-an-action")).toBe(state);
    const selected = lockPlayerAction(state, "kamehameha");
    expect(selected.playerEnergy).toBe(2);
    expect(selected.lockedPlayerAction).toBe("kamehameha");
    expect(lockPlayerAction(selected, "guard")).toBe(selected);
    const beat2 = advanceBattleState(selected);
    expect(beat2.playerEnergy).toBe(2);
    expect(beat2.playerDisplayAction).toBeNull();
    expect(isBattleInputOpen(beat2)).toBe(true);
    const reveal = advanceBattleState(beat2, "teleport");
    expect(reveal).toMatchObject({ beatIndex: 3, playerEnergy: 0, cpuEnergy: 1, playerDisplayAction: "kamehameha", cpuDisplayAction: "teleport" });
    expect(isBattleInputOpen(reveal)).toBe(false);
    expect(lockPlayerAction(reveal, "ki")).toBe(reveal);
    const result = advanceBattleState(reveal);
    expect(result).toMatchObject({ beatIndex: 4, playerEnergy: 0, cpuEnergy: 1, turnOutcome: "draw" });
  });

  it("allows the first selection in Beat2 and ignores malformed earlier requests", () => {
    const beat2 = advanceBattleState(begin());
    const malformed = lockPlayerAction(beat2, { action: "ki" });
    expect(malformed).toBe(beat2);
    expect(lockPlayerAction(malformed, "guard").lockedPlayerAction).toBe("guard");
  });

  it("defaults missing and unaffordable actions to ki only at reveal", () => {
    const unavailable = lockPlayerAction(begin(), "kamehameha");
    const before = advanceBattleState(unavailable);
    expect(before.playerEnergy).toBe(0);
    const reveal = advanceBattleState(before, "attack");
    expect(reveal).toMatchObject({ playerDisplayAction: "ki", cpuDisplayAction: "ki", playerEnergy: 1, cpuEnergy: 1 });
    const noInput = advanceBattleState(advanceBattleState(begin()), "ki");
    expect(noInput).toMatchObject({ playerDisplayAction: "ki", cpuDisplayAction: "ki", playerEnergy: 1, cpuEnergy: 1 });
  });

  it("uses online opponent choices without invoking CPU randomness", () => {
    const random = vi.spyOn(Math, "random").mockImplementation(() => { throw new Error("CPU must not run in PvP"); });
    const locked = { ...begin(), playerEnergy: 1, cpuEnergy: 1, lockedCpuAction: "guard" as const };
    const reveal = advanceBattleState(advanceBattleState(lockPlayerAction(locked, "attack")));
    expect(reveal.cpuDisplayAction).toBe("guard");
    const timeoutReveal = advanceBattleState(advanceBattleState(begin()), "ki");
    expect(timeoutReveal.cpuDisplayAction).toBe("ki");
    expect(random).not.toHaveBeenCalled();
  });

  it("CPU chooses from pre-reveal energy, before either player gains ki", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    const reveal = advanceBattleState(advanceBattleState(lockPlayerAction(begin(), "ki")));
    expect(reveal.cpuDisplayAction).toBe("ki");
    expect(reveal.cpuEnergy).toBe(1);
  });
});

describe("round and match progression", () => {
  it("preserves energy through draws and clears choices for the next turn", () => {
    const next = playTurn(begin(), "ki", "ki");
    expect(next).toMatchObject({ roundNumber: 1, turnNumber: 2, beatIndex: 1, playerEnergy: 1, cpuEnergy: 1, lockedPlayerAction: null, lockedCpuAction: null, playerDisplayAction: null, cpuDisplayAction: null, turnOutcome: null });
    expect(next.beatDurationMs).toBeLessThan(1000);
  });

  it("keeps independent scores through 1:1, 2:1, 2:2 and 3:2", () => {
    let state = begin();
    const winners = ["player", "cpu", "player", "cpu", "player"] as const;
    let playerWins = 0;
    let cpuWins = 0;
    for (const winner of winners) {
      state = playTurn(state, "ki", "ki");
      state = playTurn(state, winner === "player" ? "attack" : "ki", winner === "cpu" ? "attack" : "ki");
      if (winner === "player") playerWins += 1; else cpuWins += 1;
      expect(state.playerWins).toBe(playerWins);
      expect(state.cpuWins).toBe(cpuWins);
      expect(state.playerSlots.filter((slot) => slot === "win")).toHaveLength(playerWins);
      expect(state.cpuSlots.filter((slot) => slot === "win")).toHaveLength(cpuWins);
      expect(state.playerSlots).not.toContain("lose");
      expect(state.cpuSlots).not.toContain("lose");
      if (!state.matchWinner) {
        expect(state).toMatchObject({ playerEnergy: 0, cpuEnergy: 0, turnNumber: 1, beatDurationMs: 1000, isRoundIntro: true });
      }
    }
    expect(state.matchWinner).toBe("player");
    expect(advanceBattleState(state, "attack")).toBe(state);
    expect(lockPlayerAction(state, "ki")).toBe(state);
  });

  it("resets every match independently", () => {
    const first = createInitialBattleState();
    const second = createInitialBattleState();
    expect(first).toEqual(second);
    expect(first.playerSlots).not.toBe(second.playerSlots);
  });
});

describe("pace and CPU choices", () => {
  it("keeps two input beats usable at the fastest setting", () => {
    expect(getBeatDurationForTurn(1)).toBe(1000);
    expect(getBeatDurationForTurn(2)).toBe(965);
    expect(getBeatDurationForTurn(5)).toBe(860);
    expect(getBeatDurationForTurn(10)).toBe(685);
    expect(getBeatDurationForTurn(14)).toBe(550);
    expect(getBeatDurationForTurn(100_000)).toBe(550);
    for (const badTurn of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(getBeatDurationForTurn(badTurn)).toBe(1000);
  });

  it("keeps candidates affordable and able to defeat zero-energy guard", () => {
    for (const cpuEnergy of [0, 1, 2, 100]) {
      for (const playerEnergy of [0, 1, 2, 100]) {
        const candidates = getCpuCandidateActions(cpuEnergy, playerEnergy);
        for (const action of candidates) expect(getEnabledActionsByEnergy(cpuEnergy)).toContain(action);
        const selections = candidates.map((_, i) => decideCpuAction(cpuEnergy, playerEnergy, () => (i + 0.5) / candidates.length));
        expect(selections).toEqual(candidates);
      }
    }
    expect(getCpuCandidateActions(2, 0)).toEqual(["ki", "attack", "kamehameha"]);
    expect(decideCpuAction(2, 0, () => 0.99)).toBe("kamehameha");
  });

  it("finishes guard-only CPU matches across deterministic random streams", () => {
    for (let seed = 1; seed <= 100; seed += 1) {
      let randomState = seed;
      const random = vi.spyOn(Math, "random").mockImplementation(() => {
        randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
        return randomState / 4294967296;
      });
      let state = createInitialBattleState();
      for (let turn = 0; turn < 300 && !state.matchWinner; turn += 1) {
        if (state.isRoundIntro) state = advanceBattleState(state);
        state = lockPlayerAction(state, "guard");
        for (let beat = 0; beat < 4; beat += 1) state = advanceBattleState(state);
      }
      expect(state.matchWinner).toBe("cpu");
      random.mockRestore();
    }
  });
});

describe("visible turn feedback", () => {
  it.each([
    ["attack", "ki", "명중"],
    ["ki", "attack", "피격"],
    ["guard", "attack", "가드"],
    ["teleport", "kamehameha", "회피"],
    ["ki", "ki", "충전"],
    ["attack", "attack", "상쇄"]
  ] as const)("%s / %s gives %s", (player, cpu, feedback) => {
    const state: BattleState = { ...begin(), beatIndex: 4, playerDisplayAction: player, cpuDisplayAction: cpu, turnOutcome: resolveTurnOutcome(player, cpu) };
    expect(getTurnFeedback(state)).toBe(feedback);
    expect(getTurnFeedback({ ...state, beatIndex: 3 })).toBe("");
  });
});
