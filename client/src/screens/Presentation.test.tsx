import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createInitialBattleState } from "../game/battleState";
import { IMAGE_ASSET_PATHS } from "../game/assetPaths";
import { BattleScreen } from "./BattleScreen";
import { LobbyScreen } from "./LobbyScreen";
import { ResultScreen } from "./ResultScreen";

afterEach(cleanup);

describe("action window presentation", () => {
  const state = { ...createInitialBattleState(), isRoundIntro: false, playerEnergy: 2, cpuEnergy: 1 };
  const props = {
    backgroundImage: "/battle.png", battle: state, canInput: true,
    enabledActions: ["ki", "attack", "guard", "kamehameha", "teleport"] as const,
    isMobile: true, onSelectAction: vi.fn()
  };

  it("shows the final input beat before revealing the actions", () => {
    const { rerender } = render(<BattleScreen {...props} enabledActions={[...props.enabledActions]} battle={{ ...state, beatIndex: 2 }} />);
    expect(screen.getByText("1", { selector: ".beat-count" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "공격" }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByTestId("player-energy").textContent).toBe("2");
    expect(screen.getByTestId("opponent-energy").textContent).toBe("1");
    rerender(<BattleScreen {...props} enabledActions={[...props.enabledActions]} canInput={false} battle={{ ...state, beatIndex: 3 }} />);
    expect(screen.getByText("VS", { selector: ".beat-count" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "공격" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps an online request pending until its confirmation arrives", () => {
    const locked = { ...state, lockedPlayerAction: "attack" as const };
    const { rerender } = render(<BattleScreen {...props} enabledActions={[...props.enabledActions]} battle={locked} inputPending />);
    expect(screen.getByText("공격 확인 중")).toBeTruthy();
    expect(screen.queryByText("공격 선택 완료")).toBeNull();
    expect(screen.getByRole("button", { name: "공격" }).getAttribute("aria-pressed")).toBe("true");
    expect((screen.getByRole("button", { name: "막기" }) as HTMLButtonElement).disabled).toBe(true);
    rerender(<BattleScreen {...props} enabledActions={[...props.enabledActions]} battle={locked} inputPending={false} />);
    expect(screen.getByText("공격 선택 완료")).toBeTruthy();
  });
});

describe("image menu accessibility", () => {
  it("names each image button without adding duplicate visible text", () => {
    const quick = vi.fn();
    render(<LobbyScreen buttonImages={IMAGE_ASSET_PATHS.lobby.buttonsDesktop} onQuickMatch={quick} onVsCpu={vi.fn()} onCreateRoom={vi.fn()} onJoinRoom={vi.fn()} />);
    for (const name of ["빠른 대전", "VS CPU", "방 만들기", "참가하기"]) {
      expect(screen.getByRole("button", { name }).textContent).toBe("");
    }
    fireEvent.click(screen.getByRole("button", { name: "빠른 대전" }));
    expect(quick).toHaveBeenCalledOnce();
  });

  it("prevents duplicate rematch requests while preserving the lobby exit", () => {
    const rematch = vi.fn(), leave = vi.fn();
    render(<ResultScreen backgroundImage="/bg.png" winner="player" playerWins={3} cpuWins={2} onRematch={rematch} onBackToLobby={leave} rematchPending rematchSeconds={5} />);
    fireEvent.click(screen.getByRole("button", { name: "신청 완료" }));
    expect(rematch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "로비로" }));
    expect(leave).toHaveBeenCalledOnce();
  });
});
