import { SceneShell } from "../components/shell/SceneShell";
interface ResultScreenProps {
  backgroundImage: string;
  winner: "player" | "cpu" | null;
  playerWins: number;
  cpuWins: number;
  onRematch: () => void;
  onBackToLobby: () => void;
  opponentName?: string;
  rematchPending?: boolean;
  rematchDisabled?: boolean;
  rematchSeconds?: number | null;
  reason?: string | null;
}
export function ResultScreen({ backgroundImage, winner, playerWins, cpuWins, onRematch, onBackToLobby, opponentName = "CPU", rematchPending = false, rematchDisabled = false, rematchSeconds = null, reason = null }: ResultScreenProps) {
  return (
    <SceneShell backgroundImage={backgroundImage}>
      <SceneShell.Panel>
        <section className="scroll-panel result-panel" aria-labelledby="match-result-title">
          <h1 id="match-result-title" className={"result-title " + (winner === "player" ? "is-win" : "is-loss")}>{winner === "player" ? "승리!" : "패배"}</h1>
          <div className="result-score" aria-label={"나 " + playerWins + "승, " + opponentName + " " + cpuWins + "승"}>
            <span><small>나</small>{playerWins}</span><b aria-hidden="true">:</b><span><small>{opponentName}</small>{cpuWins}</span>
          </div>
          {reason ? <p className="result-reason" role="status">{reason}</p> : null}
          {rematchPending ? <p className="result-reason" role="status">상대의 응답을 기다리는 중{rematchSeconds !== null ? " · " + rematchSeconds + "초" : ""}</p> : rematchSeconds !== null ? <p className="result-reason">다시 대전할까요? {rematchSeconds}초</p> : null}
          <div className="result-actions">
            <button type="button" onClick={onRematch} disabled={rematchDisabled || rematchPending} className="game-button">{rematchPending ? "신청 완료" : "다시 대전"}</button>
            <button type="button" onClick={onBackToLobby} className="game-button game-button--secondary">로비로</button>
          </div>
        </section>
      </SceneShell.Panel>
    </SceneShell>
  );
}
