import { expect, test } from "@playwright/test";

for (const [width, height] of [[360, 640], [390, 844], [844, 390], [1366, 768]]) {
  test(`battle stays centered after touch and internal scroll attempts at ${width}x${height}`, async ({ browser, baseURL }, testInfo) => {
    const touch = width < 768 || height < 500;
    const context = await browser.newContext({ baseURL, viewport: { width, height }, isMobile: touch, hasTouch: touch, reducedMotion: "reduce" });
    const page = await context.newPage();
    try {
      await page.goto("/");
      await page.getByRole("button", { name: "게임 시작", exact: true }).click();
      await page.getByRole("button", { name: "VS CPU", exact: true }).click();
      const ki = page.getByRole("button", { name: "기", exact: true });
      await expect(ki).toBeEnabled();
      if (touch) await ki.tap(); else await ki.click();
      await expect(ki).toHaveAttribute("data-state", "selected");
      await expect(page.locator('main[data-beat="3"]')).toBeVisible();

      // Wide foreground art used to make overflow:hidden a horizontal scroll
      // container. Browser focus/scroll requests could move every arena child.
      await page.locator(".battle-screen").evaluate(arena => { arena.scrollLeft = 76; });
      await page.getByRole("button", { name: "대전 나가기", exact: true }).focus();
      const geometry = await page.evaluate(() => {
        const arena = document.querySelector<HTMLElement>(".battle-screen")!;
        const hud = document.querySelector<HTMLElement>(".battle-hud")!.getBoundingClientRect();
        const enemy = document.querySelector<HTMLElement>(".battle-enemy")!.getBoundingClientRect();
        const buttons = [...document.querySelectorAll<HTMLButtonElement>(".battle-screen button")].map(button => {
          const rect = button.getBoundingClientRect();
          return { name: button.getAttribute("aria-label"), left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
        });
        return { scrollX, arenaScrollLeft: arena.scrollLeft, hudCenter: hud.x + hud.width / 2, enemyCenter: enemy.x + enemy.width / 2, width: innerWidth, height: innerHeight, scrollWidth: document.documentElement.scrollWidth, scrollHeight: document.documentElement.scrollHeight, buttons };
      });
      expect(geometry.scrollX).toBe(0);
      expect(geometry.arenaScrollLeft).toBe(0);
      expect(geometry.hudCenter).toBeCloseTo(width / 2, 1);
      expect(geometry.enemyCenter).toBeCloseTo(width / 2, 1);
      expect(geometry.scrollWidth).toBe(width);
      expect(geometry.scrollHeight).toBe(height);
      for (const button of geometry.buttons) {
        expect(button.left, button.name ?? "button").toBeGreaterThanOrEqual(0);
        expect(button.right, button.name ?? "button").toBeLessThanOrEqual(width);
        expect(button.top, button.name ?? "button").toBeGreaterThanOrEqual(0);
        expect(button.bottom, button.name ?? "button").toBeLessThanOrEqual(height);
        expect(button.width).toBeGreaterThanOrEqual(44);
        expect(button.height).toBeGreaterThanOrEqual(44);
      }
      await page.screenshot({ path: testInfo.outputPath(`centered-${width}x${height}.png`) });
      await testInfo.attach("arena-geometry", { body: JSON.stringify(geometry), contentType: "application/json" });
    } finally { await context.close(); }
  });
}
