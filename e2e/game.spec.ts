import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";

async function lobby(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "게임 시작", exact: true }).click();
  await expect(page.getByRole("button", { name: "VS CPU", exact: true })).toBeVisible();
}

async function pair(browser: Browser, baseURL: string, mobile = false) {
  const contexts: BrowserContext[] = [];
  for (let i = 0; i < 2; i++) contexts.push(await browser.newContext({ baseURL, viewport: i === 1 && mobile ? { width: 390, height: 844 } : { width: 1366, height: 768 }, isMobile: i === 1 && mobile, hasTouch: i === 1 && mobile, reducedMotion: "reduce" }));
  const pages = await Promise.all(contexts.map(c => c.newPage()));
  await Promise.all(pages.map(lobby));
  return { contexts, pages, close: () => Promise.all(contexts.map(c => c.close())) };
}

async function room(pages: Page[]) {
  const [host, guest] = pages;
  await host.getByRole("button", { name: "방 만들기", exact: true }).click();
  await expect(host.locator(".room-code")).toHaveText(/^\d{6}$/);
  const code = (await host.locator(".room-code").innerText()).trim();
  await guest.getByRole("button", { name: "참가하기", exact: true }).click();
  await guest.getByLabel("방 코드", { exact: true }).fill(code);
  await guest.getByRole("button", { name: "참가하기", exact: true }).click();
  await Promise.all(pages.map(p => expect(p.getByRole("heading", { name: "준비됐나요?" })).toBeVisible()));
  await Promise.all(pages.map(p => p.getByRole("button", { name: /^준비\s*\d/ }).click()));
  await Promise.all(pages.map(p => expect(p.locator("main[data-beat]")).toBeVisible()));
}

async function inputState(page: Page) {
  return page.evaluate(() => {
    const arena = document.querySelector("main[data-beat]");
    const ki = document.querySelector<HTMLButtonElement>('button[aria-label="기"]');
    return {
      active: !!arena,
      open: !!ki && !ki.disabled,
      beat: Number(arena?.getAttribute("data-beat")),
      energy: Number(document.querySelector('[data-testid="player-energy"]')?.textContent ?? 0)
    };
  });
}

test("CPU touch selection, energy and the two input beats are visible", async ({ browser, baseURL }) => {
  const c = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
  const page = await c.newPage();
  try {
    await lobby(page);
    await page.getByRole("button", { name: "VS CPU", exact: true }).click();
    const ki = page.getByRole("button", { name: "기", exact: true });
    await expect(ki).toBeEnabled();
    await expect(page.locator(".beat-count")).toHaveText("2");
    await expect(page.getByTestId("player-energy")).toHaveText("0");
    await expect(page.getByTestId("opponent-energy")).toHaveText("0");
    await ki.tap();
    await expect(ki).toHaveAttribute("data-state", "selected");
    await expect(page.getByRole("button", { name: "막기", exact: true })).toBeDisabled();
    await expect(page.locator('main[data-beat="3"]')).toBeVisible();
    await expect(page.getByTestId("player-energy")).toHaveText("1");
    await expect(page.locator(".beat-count")).toHaveText("VS");
    await page.getByRole("button", { name: "대전 나가기", exact: true }).click();
    await page.getByRole("button", { name: "나가기", exact: true }).click();
    await expect(page.getByRole("button", { name: "VS CPU", exact: true })).toBeVisible();
  } finally { await c.close(); }
});

test("room PvP completes a match with mirrored scores and mutual rematch", async ({ browser, baseURL }) => {
  const p = await pair(browser, baseURL!, true);
  const [hero, rival] = p.pages;
  try {
    await room(p.pages);
    const started = Date.now();
    while (Date.now() - started < 60000) {
      if (await hero.getByRole("heading", { name: "승리!", exact: true }).isVisible()) break;
      for (let i = 0; i < p.pages.length; i++) {
        const state = await inputState(p.pages[i]);
        if (state.open) await p.pages[i].keyboard.press(i === 0 && state.energy > 0 ? "f" : "d");
      }
      await hero.waitForTimeout(45);
    }
    await expect(hero.getByRole("heading", { name: "승리!", exact: true })).toBeVisible();
    await expect(rival.getByRole("heading", { name: "패배", exact: true })).toBeVisible();
    await expect(hero.locator(".result-score")).toHaveAttribute("aria-label", /나 3승,.* 0승/);
    await expect(rival.locator(".result-score")).toHaveAttribute("aria-label", /나 0승,.* 3승/);
    await hero.getByRole("button", { name: "다시 대전", exact: true }).click();
    await expect(hero.getByText(/상대의 응답을 기다리는 중/)).toBeVisible();
    await rival.getByRole("button", { name: "다시 대전", exact: true }).click();
    await Promise.all(p.pages.map(page => expect(page.locator('main[data-round="1"][data-turn="1"]')).toBeVisible()));
    await expect(hero.getByTestId("player-energy")).toHaveText("0");
  } finally { await p.close(); }
});

test("quick match can be cancelled, then starts and reports a forfeit", async ({ browser, baseURL }) => {
  const p = await pair(browser, baseURL!);
  const [a, b] = p.pages;
  try {
    await a.getByRole("button", { name: "빠른 대전", exact: true }).click();
    await a.getByRole("button", { name: "매칭 취소", exact: true }).click();
    await expect(a.getByRole("button", { name: "VS CPU", exact: true })).toBeVisible();
    await Promise.all(p.pages.map(page => page.getByRole("button", { name: "빠른 대전", exact: true }).click()));
    await Promise.all(p.pages.map(page => page.getByRole("button", { name: /^준비\s*\d/ }).click()));
    await expect(a.locator("main[data-beat]")).toBeVisible();
    await a.getByRole("button", { name: "대전 나가기", exact: true }).click();
    await a.getByRole("button", { name: "나가기", exact: true }).click();
    await expect(b.getByRole("heading", { name: "승리!", exact: true })).toBeVisible();
    await expect(a.getByRole("button", { name: "VS CPU", exact: true })).toBeVisible();
  } finally { await p.close(); }
});

test("refresh resumes the same match and opponent pause is cleared", async ({ browser, baseURL }) => {
  const p = await pair(browser, baseURL!);
  try {
    await room(p.pages);
    const [a, b] = p.pages;
    await expect(a.getByRole("button", { name: "기", exact: true })).toBeEnabled();
    await a.keyboard.press("d");
    await a.reload();
    await expect(a.locator("main[data-beat]")).toBeVisible({ timeout: 10000 });
    await expect(b.locator("main[data-paused='false']")).toBeVisible({ timeout: 10000 });
    await expect(a.getByTestId("player-energy")).toBeVisible();
    await expect(a.getByRole("button", { name: "게임 시작", exact: true })).toHaveCount(0);
  } finally { await p.close(); }
});

test("invalid room code gives a recoverable message", async ({ page }) => {
  await lobby(page);
  await page.getByRole("button", { name: "참가하기", exact: true }).click();
  await page.getByLabel("방 코드", { exact: true }).fill("000000");
  await page.getByRole("button", { name: "참가하기", exact: true }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByLabel("방 코드", { exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "로비", exact: true }).click();
  await expect(page.getByRole("button", { name: "VS CPU", exact: true })).toBeVisible();
});
