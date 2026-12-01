import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";

const SESSION_KEY = "clapping.online.v2";

async function enterLobby(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "게임 시작", exact: true }).click();
  await expect(page.getByRole("button", { name: "VS CPU", exact: true })).toBeVisible();
}

async function createPair(browser: Browser, baseURL: string) {
  const contexts: BrowserContext[] = [];
  for (let i = 0; i < 2; i++) {
    contexts.push(await browser.newContext({ baseURL, viewport: { width: 1366, height: 768 }, reducedMotion: "reduce" }));
  }
  const pages = await Promise.all(contexts.map(context => context.newPage()));
  await Promise.all(pages.map(enterLobby));
  return { contexts, pages, close: () => Promise.all(contexts.map(context => context.close())) };
}

async function joinRoom(pages: Page[]) {
  const [host, guest] = pages;
  await host.getByRole("button", { name: "방 만들기", exact: true }).click();
  await expect(host.locator(".room-code")).toHaveText(/^\d{6}$/);
  const code = (await host.locator(".room-code").innerText()).trim();
  await guest.getByRole("button", { name: "참가하기", exact: true }).click();
  await guest.getByLabel("방 코드", { exact: true }).fill(code);
  await guest.getByRole("button", { name: "참가하기", exact: true }).click();
  await Promise.all(pages.map(page => expect(page.getByRole("heading", { name: "준비됐나요?" })).toBeVisible()));
  return code;
}

async function startRoom(pages: Page[]) {
  await joinRoom(pages);
  await Promise.all(pages.map(page => page.getByRole("button", { name: /^준비\s*\d/ }).click()));
  await Promise.all(pages.map(page => expect(page.locator("main[data-beat]")).toBeVisible()));
}

async function battlePosition(page: Page) {
  return page.locator("main[data-beat]").evaluate(arena => ({
    round: arena.getAttribute("data-round"),
    turn: arena.getAttribute("data-turn"),
    beat: arena.getAttribute("data-beat")
  }));
}

test("disconnect pauses the opponent and awards a forfeit after the real 15-second grace", async ({ browser, baseURL }, testInfo) => {
  const pair = await createPair(browser, baseURL!);
  const [remaining] = pair.pages;
  try {
    await startRoom(pair.pages);
    await expect(remaining.getByRole("button", { name: "기", exact: true })).toBeEnabled();
    const disconnectedAt = Date.now();
    await pair.contexts[1].close();
    await expect(remaining.locator("main[data-paused='true']")).toBeVisible();
    await expect(remaining.getByText("상대가 다시 연결하고 있어요", { exact: true })).toBeVisible();
    await expect(remaining.getByRole("button", { name: "기", exact: true })).toBeDisabled();
    const stopped = await battlePosition(remaining);
    await remaining.screenshot({ path: testInfo.outputPath("disconnect-paused.png") });

    // The server keeps the same phase while a real reconnect window elapses.
    await remaining.waitForTimeout(2200);
    expect(await battlePosition(remaining)).toEqual(stopped);
    await expect(remaining.getByRole("heading", { name: "승리!", exact: true })).toHaveCount(0);
    await expect(remaining.getByRole("heading", { name: "승리!", exact: true })).toBeVisible({ timeout: 17000 });
    const elapsed = Date.now() - disconnectedAt;
    expect(elapsed).toBeGreaterThanOrEqual(14500);
    expect(elapsed).toBeLessThan(20500);
    await expect(remaining.getByText("기권으로 대전이 끝났어요.", { exact: true })).toBeVisible();
    await expect(remaining.locator(".result-score")).toHaveAttribute("aria-label", /나 3승/);
    await remaining.screenshot({ path: testInfo.outputPath("disconnect-forfeit-win.png") });
    await testInfo.attach("disconnect-timing", { body: JSON.stringify({ graceMs: elapsed, stopped }), contentType: "application/json" });
  } finally { await pair.close(); }
});

test("ready timeout keeps the room and both players can prepare again", async ({ browser, baseURL }, testInfo) => {
  const pair = await createPair(browser, baseURL!);
  const [host, guest] = pair.pages;
  try {
    const code = await joinRoom(pair.pages);
    const waitingAt = Date.now();
    await host.getByRole("button", { name: /^준비\s*\d/ }).click();
    await expect(host.getByRole("button", { name: /^준비 완료/ })).toBeDisabled();
    await expect(guest.getByRole("button", { name: /^준비\s*\d/ })).toBeEnabled();
    await expect(host.getByRole("button", { name: "다시 준비", exact: true })).toBeVisible({ timeout: 12000 });
    expect(Date.now() - waitingAt).toBeGreaterThanOrEqual(9000);
    await Promise.all(pair.pages.map(async page => {
      await expect(page.locator(".room-code")).toHaveText(code);
      await expect(page.getByRole("heading", { name: "준비 시간이 끝났어요", exact: true })).toBeVisible();
      await expect(page.locator("main[data-beat]")).toHaveCount(0);
    }));
    await host.screenshot({ path: testInfo.outputPath("ready-timeout-room-preserved.png") });
    await host.getByRole("button", { name: "다시 준비", exact: true }).click();
    await expect(host.getByRole("button", { name: /^준비 완료/ })).toBeDisabled();
    await guest.getByRole("button", { name: /^준비\s*\d/ }).click();
    await Promise.all(pair.pages.map(page => expect(page.locator('main[data-round="1"][data-turn="1"][data-paused="false"]')).toBeVisible()));
    await expect(host.getByRole("button", { name: "기", exact: true })).toBeEnabled();
    await host.screenshot({ path: testInfo.outputPath("ready-recovered-battle.png") });
  } finally { await pair.close(); }
});

test("a newer browser with the same guest session replaces the old window and resumes play", async ({ browser, baseURL }, testInfo) => {
  const pair = await createPair(browser, baseURL!);
  const [original, opponent] = pair.pages;
  let replacementContext: BrowserContext | undefined;
  const oldActions: string[] = [];
  original.on("websocket", socket => socket.on("framesent", frame => {
    const payload = String(frame.payload);
    if (payload.includes('"type":"action"')) oldActions.push(payload);
  }));
  try {
    await startRoom(pair.pages);
    const savedSession = await original.evaluate(key => sessionStorage.getItem(key), SESSION_KEY);
    expect(savedSession).not.toBeNull();
    const before = JSON.parse(savedSession!);
    expect(before.active).toBe(true);
    expect(before.matchId).toEqual(expect.any(String));

    replacementContext = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
    await replacementContext.addInitScript(({ key, value }) => sessionStorage.setItem(key, value), { key: SESSION_KEY, value: savedSession! });
    const replacement = await replacementContext.newPage();
    await replacement.goto("/");
    await expect(original.getByText("다른 창에서 접속했어요", { exact: true })).toBeVisible();
    await expect(original.getByRole("button", { name: "기", exact: true })).toBeDisabled();
    await expect(replacement.locator('main[data-paused="false"]')).toBeVisible();
    await expect(opponent.locator('main[data-paused="false"]')).toBeVisible();
    await expect(replacement.getByRole("button", { name: "게임 시작", exact: true })).toHaveCount(0);
    const restored = await replacement.evaluate(key => JSON.parse(sessionStorage.getItem(key)!), SESSION_KEY);
    expect(restored.token).toBe(before.token);
    expect(restored.matchId).toBe(before.matchId);
    await original.screenshot({ path: testInfo.outputPath("session-old-window-replaced.png") });

    const previousActionCount = oldActions.length;
    await original.keyboard.press("j");
    await expect(replacement.getByRole("button", { name: "기", exact: true })).toBeEnabled();
    const energyBefore = Number(await replacement.getByTestId("player-energy").innerText());
    await replacement.getByRole("button", { name: "기", exact: true }).tap();
    await expect(replacement.getByRole("button", { name: "기", exact: true })).toHaveAttribute("data-state", "selected");
    await expect(replacement.getByTestId("player-energy")).toHaveText(String(energyBefore + 1));
    expect(oldActions).toHaveLength(previousActionCount);
    await replacement.screenshot({ path: testInfo.outputPath("session-new-mobile-window-playing.png") });
  } finally {
    await replacementContext?.close();
    await pair.close();
  }
});
