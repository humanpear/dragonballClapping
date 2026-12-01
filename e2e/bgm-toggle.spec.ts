import { expect, test } from "@playwright/test";

test("BGM mute preference survives a reload", async ({ page }) => {
  await page.addInitScript(() => {
    const trackedWindow = window as Window & { __bgmPlayAttempts?: number };
    const originalPlay = HTMLMediaElement.prototype.play;
    trackedWindow.__bgmPlayAttempts = 0;
    HTMLMediaElement.prototype.play = function playWithTracking() {
      trackedWindow.__bgmPlayAttempts = (trackedWindow.__bgmPlayAttempts ?? 0) + 1;
      return originalPlay.call(this);
    };
  });

  await page.goto("/");
  await expect(page.getByRole("button", { name: "게임 시작", exact: true })).toBeVisible();
  expect(await page.evaluate(
    () => (window as Window & { __bgmPlayAttempts?: number }).__bgmPlayAttempts ?? 0
  )).toBe(0);
  await page.getByRole("button", { name: "게임 시작", exact: true }).click();
  await expect.poll(() => page.evaluate(
    () => (window as Window & { __bgmPlayAttempts?: number }).__bgmPlayAttempts ?? 0
  )).toBeGreaterThan(0);

  const muteButton = page.getByRole("button", { name: "배경음악 끄기" });
  await expect(muteButton).toBeVisible();
  await muteButton.click();

  await page.reload();
  await page.getByRole("button", { name: "게임 시작", exact: true }).click();
  await expect(page.getByRole("button", { name: "배경음악 켜기" })).toBeVisible();
});
