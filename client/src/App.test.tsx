import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import App from "./App";

describe("App", () => {
  it("opens on the image title with a single start action", () => {
    const html = renderToStaticMarkup(<App />);

    expect(html).toContain('aria-label="게임 시작"');
    expect(html).not.toContain("화면을 눌러 시작");
    expect(html).toContain("배경음악 끄기");
  });
});
