import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { BgmToggle } from "./BgmToggle";

describe("BgmToggle", () => {
  it("exposes the enabled state and toggles from the button", () => {
    const onToggle = vi.fn();
    render(<BgmToggle enabled onToggle={onToggle} />);

    const button = screen.getByRole("button", { name: "배경음악 끄기" });
    expect(button.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(button);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("labels the muted state", () => {
    render(<BgmToggle enabled={false} onToggle={() => undefined} />);

    expect(
      screen.getByRole("button", { name: "배경음악 켜기" }).getAttribute("aria-pressed")
    ).toBe("false");
  });
});
