import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SharedMenuVideoBackground } from "./SharedMenuVideoBackground";

describe("SharedMenuVideoBackground", () => {
  it("renders a muted, looping, inline autoplay video with a poster fallback", () => {
    const { container } = render(
      <SharedMenuVideoBackground
        videoSrc="/videos/shared/start-lobby-bg-desktop.mp4"
        posterSrc="/images/shared/start-lobby-bg-desktop.png"
      />
    );

    const video = container.querySelector("video");
    const source = container.querySelector("source");

    expect(video).not.toBeNull();
    expect(video?.autoplay).toBe(true);
    expect(video?.muted).toBe(true);
    expect(video?.loop).toBe(true);
    expect(video?.playsInline).toBe(true);
    expect(video?.poster).toContain("/images/shared/start-lobby-bg-desktop.png");
    expect(source?.getAttribute("src")).toBe(
      "/videos/shared/start-lobby-bg-desktop.mp4"
    );
    expect(source?.getAttribute("type")).toBe("video/mp4");
  });
});
