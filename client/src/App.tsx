import { useCallback, useEffect, useRef, useState } from "react";
import { useBgm, type BgmScreen } from "./audio/useBgm";
import { BgmToggle } from "./components/audio/BgmToggle";
import { LeaveDialog } from "./components/LeaveDialog";
import { IMAGE_ASSET_PATHS } from "./game/assetPaths";
import { canAffordAction, getEnabledActionsByEnergy, type Action } from "./game/core";
import { preloadBattleImages } from "./game/preloadBattleImages";
import { useClock } from "./hooks/useClock";
import { useCpuMatch } from "./hooks/useCpuMatch";
import { useIsMobile } from "./hooks/useIsMobile";
import { useOnlineMatch } from "./online/useOnlineMatch";
import { onlineReason } from "./online/messages";
import { BattleScreen } from "./screens/BattleScreen";
import { LobbyScreen } from "./screens/LobbyScreen";
import { OnlineScreen } from "./screens/OnlineScreen";
import { ResultScreen } from "./screens/ResultScreen";
import { StartScreen } from "./screens/StartScreen";

type Screen = "start" | "lobby" | "battle" | "result" | "online";
const KEY_ACTIONS: Record<string, Action> = { d: "ki", f: "attack", " ": "kamehameha", j: "guard", k: "teleport" };

function App() {
  const [screen, setScreen] = useState<Screen>("start");
  const [entry, setEntry] = useState<"quick" | "create" | "join">("quick");
  const [loading, setLoading] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const cancelLeave = useCallback(() => setLeaving(false), []);
  const launchId = useRef(0);
  const isMobile = useIsMobile(768);
  const online = useOnlineMatch();
  const snapshot = online.snapshot;
  const isOnline = online.active || screen === "online";
  const onlineBattle = isOnline && snapshot?.status === "battle" && snapshot.battle;
  const onlineResult = isOnline && snapshot?.status === "result" && snapshot.battle;
  const localActive = !isOnline && screen === "battle";
  const cpu = useCpuMatch(localActive);
  const selectCpu = cpu.select;
  const now = useClock(screen !== "start" || online.active);
  const serverNow = now + online.clockOffset;
  const bgmScreen: BgmScreen = isOnline ? onlineBattle ? "battle" : onlineResult ? "result" : "lobby" : screen;
  const { bgmEnabled, toggleBgm, unlockBgm } = useBgm(bgmScreen);
  const background = isMobile ? IMAGE_ASSET_PATHS.shared.startLobbyBackgroundMobile : IMAGE_ASSET_PATHS.shared.startLobbyBackgroundDesktop;
  const battleBackground = isMobile ? IMAGE_ASSET_PATHS.battle.backgroundMobile : IMAGE_ASSET_PATHS.battle.backgroundDesktop;
  const battle = onlineBattle || onlineResult || cpu.battle;
  const paused = onlineBattle ? snapshot!.paused || online.connection !== "connected" : cpu.paused;
  const canInput = (onlineBattle || localActive) && !paused && !battle.isRoundIntro && !battle.matchWinner && battle.beatIndex <= 2 && (!onlineBattle || !snapshot!.inputDeadline || serverNow <= snapshot!.inputDeadline);

  const navigate = useCallback((next: Screen) => {
    history.pushState({ clapping: next }, "");
    setScreen(next);
  }, []);
  const leave = useCallback(() => {
    launchId.current++;
    online.client.leave();
    setLeaving(false);
    setLoading(false);
    setScreen("lobby");
  }, [online.client]);

  useEffect(() => {
    const onBack = () => leave();
    window.addEventListener("popstate", onBack);
    return () => window.removeEventListener("popstate", onBack);
  }, [leave]);

  useEffect(() => {
    if (screen !== "battle" || isOnline || !cpu.battle.matchWinner) return;
    const timer = window.setTimeout(() => setScreen("result"), 700);
    return () => window.clearTimeout(timer);
  }, [screen, isOnline, cpu.battle.matchWinner]);

  const select = useCallback((action: Action) => {
    if (!canInput || leaving || battle.lockedPlayerAction || online.pendingAction || !canAffordAction(battle.playerEnergy, action)) return;
    if (onlineBattle) online.client.action(action);
    else selectCpu(action);
  }, [canInput, leaving, battle.lockedPlayerAction, battle.playerEnergy, online.pendingAction, onlineBattle, online.client, selectCpu]);

  useEffect(() => {
    if (!onlineBattle && !localActive) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.repeat || event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || leaving) return;
      const action = KEY_ACTIONS[event.key.toLowerCase()];
      if (!action) return;
      event.preventDefault();
      select(action);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onlineBattle, localActive, leaving, select]);

  const startCpu = async () => {
    if (loading) return;
    setLeaving(false);
    setLoading(true);
    const request = ++launchId.current;
    await preloadBattleImages(isMobile);
    if (request !== launchId.current) return;
    cpu.start();
    setLoading(false);
    navigate("battle");
  };
  const startOnline = (mode: "quick" | "create" | "join") => {
    setLeaving(false);
    setEntry(mode);
    navigate("online");
    void preloadBattleImages(isMobile);
    if (mode !== "join") online.client.begin({ type: mode === "quick" ? "queue_join" : "create_room" });
  };

  let content;
  const returnedToLobby = isOnline && !online.active && snapshot?.status === "lobby";
  if ((onlineBattle || localActive) && !returnedToLobby) {
    const displayed = online.pendingAction ? { ...battle, lockedPlayerAction: online.pendingAction } : battle;
    content = <BattleScreen backgroundImage={battleBackground} battle={displayed} canInput={Boolean(canInput)} enabledActions={getEnabledActionsByEnergy(battle.playerEnergy)} isMobile={isMobile} onSelectAction={select} selfName={onlineBattle ? snapshot!.selfName : "나"} opponentName={onlineBattle ? snapshot!.opponentName : "CPU"} phaseStartedAt={onlineBattle ? snapshot!.phaseStartedAt ?? undefined : cpu.phaseStartedAt} phaseDeadline={onlineBattle ? snapshot!.deadline ?? undefined : cpu.deadline} inputDeadline={onlineBattle ? snapshot!.inputDeadline ?? undefined : cpu.inputDeadline} now={onlineBattle ? serverNow : now} paused={Boolean(paused)} inputPending={Boolean(online.pendingAction)} onLeave={() => setLeaving(true)} />;
  } else if ((onlineResult || screen === "result") && !returnedToLobby) {
    content = <ResultScreen backgroundImage={background} winner={battle.matchWinner} playerWins={battle.playerWins} cpuWins={battle.cpuWins} onRematch={onlineResult ? () => { setLeaving(false); online.client.rematch(true); } : startCpu} onBackToLobby={leave} opponentName={onlineResult ? snapshot!.opponentName : "CPU"} rematchPending={onlineResult ? snapshot!.rematch[0] === true : false} rematchDisabled={onlineResult ? online.connection !== "connected" : loading} rematchSeconds={onlineResult && snapshot!.deadline ? Math.max(0, Math.ceil((snapshot!.deadline - serverNow) / 1000)) : null} reason={onlineResult ? onlineReason(snapshot!.reason) : null} />;
  } else if (isOnline && !returnedToLobby) {
    content = <OnlineScreen backgroundImage={background} entry={entry} connection={online.connection} snapshot={snapshot} error={online.error} now={serverNow} onJoin={code => online.client.begin({ type: "join_room", code })} onReady={online.client.ready} onRetry={online.client.retryConnection} onLeave={leave} />;
  } else if (screen === "start" && !returnedToLobby) {
    content = <StartScreen backgroundImage={background} startButtonImage={isMobile ? IMAGE_ASSET_PATHS.start.startButtonMobile : IMAGE_ASSET_PATHS.start.startButtonDesktop} onStart={() => { unlockBgm(); navigate("lobby"); }} />;
  } else {
    content = <LobbyScreen backgroundImage={background} buttonImages={IMAGE_ASSET_PATHS.lobby.buttonsDesktop} onQuickMatch={() => startOnline("quick")} onVsCpu={startCpu} onCreateRoom={() => startOnline("create")} onJoinRoom={() => startOnline("join")} />;
  }

  return <div className="game-app">
    {content}
    <BgmToggle enabled={bgmEnabled} onToggle={toggleBgm} />
    {loading && <div className="game-loading" role="status">준비 중…</div>}
    {returnedToLobby && onlineReason(snapshot?.reason) && <p className="battle-notice" role="status" onClick={leave}>{onlineReason(snapshot?.reason)}</p>}
    {onlineBattle && (paused || online.connection === "replaced" || online.connection === "error") && <div className="connection-overlay"><section className="scroll-panel"><p role="status">{online.connection === "replaced" ? "다른 창에서 접속했어요" : online.connection === "error" ? online.error ?? "연결할 수 없어요" : online.connection === "connected" ? "상대가 다시 연결하고 있어요" : "다시 연결하는 중…"}</p>{snapshot!.reconnectDeadline && <strong>{Math.max(0, Math.ceil((snapshot!.reconnectDeadline - serverNow) / 1000))}</strong>}{(online.connection === "replaced" || online.connection === "error") && <button className="game-button" onClick={leave}>로비</button>}</section></div>}
    {onlineBattle && online.error && !paused && <p role="alert" className="battle-notice" onAnimationEnd={online.client.clearError}>{online.error}</p>}
    {leaving && (localActive || onlineBattle) && <LeaveDialog online={Boolean(onlineBattle)} onCancel={cancelLeave} onLeave={leave} />}
  </div>;
}

export default App;
