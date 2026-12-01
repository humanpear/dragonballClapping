import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LandingScreen } from "./LandingScreen";

describe("LandingScreen", () => {
  it("enters the game from the full-screen prompt", () => {
    const onEnter = vi.fn();
    render(<LandingScreen onEnter={onEnter} />);

    const enterButton = screen.getByRole("button", { name: "화면을 눌러 시작" });
    expect(enterButton.textContent).toContain("화면을 눌러 시작");

    fireEvent.click(enterButton);
    expect(onEnter).toHaveBeenCalledTimes(1);
  });
});
