import { useState, type FormEvent } from "react";
import type { OnlineSnapshot } from "../../../shared/protocol";
import type { OnlineState } from "../online/OnlineClient";
import { SceneShell } from "../components/shell/SceneShell";

interface Props {
  backgroundImage: string;
  entry: "quick" | "create" | "join";
  connection: OnlineState["connection"];
  snapshot: OnlineSnapshot | null;
  error: string | null;
  now: number;
  onJoin: (code: string) => void;
  onReady: () => void;
  onRetry: () => void;
  onLeave: () => void;
}

export function OnlineScreen({ backgroundImage, entry, connection, snapshot, error, now, onJoin, onReady, onRetry, onLeave }: Props) {
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  const status = snapshot?.status;
  const joining = entry === "join" && (!snapshot || status === "lobby");
  const ready = status === "ready";
  const broken = connection === "error" || connection === "replaced";
  const connecting = connection === "connecting" || connection === "reconnecting";
  const seconds = snapshot?.deadline ? Math.max(0, Math.ceil((snapshot.deadline - now) / 1000)) : null;
  const submit = (event: FormEvent) => { event.preventDefault(); if (/^\d{6}$/.test(code)) onJoin(code); };

  return (
    <SceneShell backgroundImage={backgroundImage}>
      <div className="online-stage">
        <section className="scroll-panel online-panel" aria-labelledby="online-heading">
          <h1 id="online-heading">{broken ? "연결을 확인해 주세요" : ready ? "준비됐나요?" : joining ? "참가하기" : status === "room" ? snapshot?.reason === "ready_timeout" ? "준비 시간이 끝났어요" : "친구를 기다리는 중" : "상대를 찾는 중"}</h1>
          {snapshot?.roomCode && (
            <div className="room-code-block">
              <span className="room-code" aria-label={`방 코드 ${snapshot.roomCode}`}>{snapshot.roomCode}</span>
              <button className="game-button game-button--secondary" onClick={async () => {
                try { await navigator.clipboard.writeText(snapshot.roomCode!); setCopied(true); } catch { setCopied(false); }
              }}>{copied ? "복사했어요" : "코드 복사"}</button>
            </div>
          )}
          {joining && !broken && (
            <form onSubmit={submit} className="join-form">
              <label htmlFor="room-code">방 코드</label>
              <input id="room-code" name="roomCode" inputMode="numeric" autoComplete="off" pattern="[0-9]{6}" maxLength={6} placeholder="000000" value={code} onChange={event => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} required autoFocus />
              <button className="game-button" type="submit" disabled={code.length !== 6 || connecting}>{connecting ? "연결 중…" : "참가하기"}</button>
            </form>
          )}
          {ready && snapshot && (
            <>
              <div className="ready-players">
                <span>{snapshot.selfName}<strong>{snapshot.ready[0] ? "✓" : "…"}</strong></span>
                <span>{snapshot.opponentName}<strong>{snapshot.ready[1] ? "✓" : "…"}</strong></span>
              </div>
              <button className="game-button" onClick={onReady} disabled={snapshot.ready[0] || connection !== "connected"}>{snapshot.ready[0] ? "준비 완료" : "준비"}{seconds !== null && <span className="button-countdown"> {seconds}</span>}</button>
            </>
          )}
          {!joining && !ready && !broken && <div className="waiting-orbit" role="status" aria-label={connecting ? "서버 연결 중" : "상대 대기 중"}><i /><i /><i /></div>}
          {status === "room" && snapshot?.reason === "ready_timeout" && <button className="game-button" onClick={onReady}>다시 준비</button>}
          {error && <p role="alert" className="game-notice">{error}</p>}
          {broken && connection !== "replaced" && <button className="game-button" onClick={onRetry}>다시 연결</button>}
          <button className="game-button game-button--secondary" onClick={onLeave}>{status === "queue" ? "매칭 취소" : "로비"}</button>
        </section>
      </div>
    </SceneShell>
  );
}
