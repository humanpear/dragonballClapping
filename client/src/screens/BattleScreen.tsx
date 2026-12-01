import type { CSSProperties } from "react";
import { BattleFrame } from "../components/battle/BattleFrame";
import { IMAGE_ASSET_PATHS } from "../game/assetPaths";
import { getTurnFeedback, type BattleState } from "../game/battleState";
import { ACTION_COST, type Action } from "../game/core";

const ACTION_LABELS: Record<Action, string> = { ki: "기", attack: "공격", guard: "막기", kamehameha: "에네르기파", teleport: "순간이동" };
const ACTION_KEYS: Record<Action, string> = { ki: "D", attack: "F", guard: "J", kamehameha: "SPACE", teleport: "K" };
const LEFT_ACTIONS: Action[] = ["ki", "attack", "kamehameha"];
const RIGHT_ACTIONS: Action[] = ["guard", "teleport"];

interface BattleScreenProps {
  backgroundImage: string;
  battle: BattleState;
  canInput: boolean;
  enabledActions: Action[];
  isMobile: boolean;
  onSelectAction: (action: Action) => void;
  selfName?: string;
  opponentName?: string;
  phaseStartedAt?: number;
  phaseDeadline?: number;
  inputDeadline?: number;
  now?: number;
  paused?: boolean;
  inputPending?: boolean;
  onLeave?: () => void;
}

function FighterHud({ name, energy, wins, action, self = false }: { name: string; energy: number; wins: number; action: Action | null; self?: boolean }) {
  return (
    <section className={"fighter-hud " + (self ? "fighter-hud--self" : "fighter-hud--opponent")} aria-label={name + ", 기 " + energy + ", " + wins + "승"}>
      <span className="fighter-name">{name}</span>
      <div className="score-slots" aria-hidden="true">
        {[0, 1, 2].map(index => <img key={index} src={index < wins ? IMAGE_ASSET_PATHS.battle.topHud.resultSlotWin : IMAGE_ASSET_PATHS.battle.topHud.resultSlotEmpty} alt="" />)}
      </div>
      <div className="fighter-energy"><span aria-hidden="true">氣</span><b data-testid={self ? "player-energy" : "opponent-energy"}>{energy}</b>
        {action ? <img className="last-action" src={IMAGE_ASSET_PATHS.battle.actionIcons[action]} alt={ACTION_LABELS[action]} /> : <span className="last-action-placeholder" />}
      </div>
    </section>
  );
}

export function BattleScreen({ backgroundImage, battle, canInput, enabledActions, isMobile, onSelectAction, selfName = "나", opponentName = "CPU", phaseStartedAt, phaseDeadline, inputDeadline, now, paused = false, inputPending = false, onLeave }: BattleScreenProps) {
  const isBeatPose = battle.beatIndex <= 2;
  const opponentImage = battle.beatIndex === 1 ? IMAGE_ASSET_PATHS.battle.beatPoses.enemyBeat1
    : battle.beatIndex === 2 ? IMAGE_ASSET_PATHS.battle.beatPoses.enemyBeat2
    : IMAGE_ASSET_PATHS.battle.opponentActions[battle.cpuDisplayAction ?? "default"];
  const playerImage = battle.beatIndex === 1 ? IMAGE_ASSET_PATHS.battle.beatPoses.playerBeat1
    : battle.beatIndex === 2 ? (isMobile ? IMAGE_ASSET_PATHS.battle.beatPoses.playerBeat2Mobile : IMAGE_ASSET_PATHS.battle.beatPoses.playerBeat2)
    : IMAGE_ASSET_PATHS.battle.playerActions[battle.playerDisplayAction ?? "ki"];
  const fallback = battle.beatIndex === 2 ? IMAGE_ASSET_PATHS.battle.beatPoses.playerBeat2 : IMAGE_ASSET_PATHS.battle.playerActions.ki;
  const locked = Boolean(battle.lockedPlayerAction);
  const feedback = getTurnFeedback(battle);
  const phaseProgress = now !== undefined && phaseDeadline !== undefined && phaseStartedAt !== undefined && phaseDeadline > phaseStartedAt
    ? Math.max(0, Math.min(1, (now - phaseStartedAt) / (phaseDeadline - phaseStartedAt))) : 0;
  const remaining = now !== undefined && inputDeadline !== undefined ? Math.max(0, (inputDeadline - now) / 1000) : null;
  const inputLabel = paused ? "잠시 멈춤" : inputPending ? "확인 중" : locked ? "선택 완료" : "선택";
  const phaseLabel = battle.isRoundIntro ? "준비" : battle.beatIndex <= 2 ? inputLabel : battle.beatIndex === 3 ? "대결" : "결과";

  function actionButton(action: Action) {
    const selected = battle.lockedPlayerAction === action;
    const unavailable = !enabledActions.includes(action);
    return <BattleFrame.ActionButton key={action}
      iconSrc={IMAGE_ASSET_PATHS.battle.actionIcons[action]} aria-label={ACTION_LABELS[action]}
      title={ACTION_LABELS[action] + (action === "ki" ? " · 기 +1" : " · 기 " + ACTION_COST[action]) + " · " + ACTION_KEYS[action]}
      selected={selected} pending={selected && inputPending} unavailable={unavailable} closed={!canInput || locked || paused}
      energyCost={ACTION_COST[action]} shortcut={ACTION_KEYS[action]}
      disabled={!canInput || locked || unavailable || paused}
      onClick={() => onSelectAction(action)} />;
  }

  return (
    <BattleFrame backgroundImage={backgroundImage} data-beat={battle.beatIndex} data-paused={paused} data-round={battle.roundNumber} data-turn={battle.turnNumber}>
      {onLeave ? <button type="button" className="battle-leave" aria-label="대전 나가기" onClick={onLeave}>‹<span className="sr-only">나가기</span></button> : null}
      <header className="battle-hud">
        <FighterHud name={selfName} energy={battle.playerEnergy} wins={battle.playerWins} action={battle.playerDisplayAction} self />
        <div className="beat-display" data-input-open={canInput && !paused} aria-label={phaseLabel + (remaining !== null && canInput ? ", " + remaining.toFixed(1) + "초 남음" : "")}>
          <strong className="beat-count" aria-hidden="true">{battle.isRoundIntro ? "·" : paused ? "Ⅱ" : battle.beatIndex <= 2 ? 3 - battle.beatIndex : battle.beatIndex === 3 ? "VS" : "!"}</strong>
          <span className="beat-label" role="status">{phaseLabel}</span>
          <div className="beat-track" aria-hidden="true">
            {[1, 2, 3, 4].map(beat => <span key={beat} className={"beat-segment " + (beat <= 2 ? "is-input " : "") + (beat === battle.beatIndex ? "is-active " : "") + (beat < battle.beatIndex ? "is-complete" : "")}>
              <i style={{ "--beat-fill": beat < battle.beatIndex ? 1 : beat === battle.beatIndex ? phaseProgress : 0 } as CSSProperties} />
            </span>)}
          </div>
        </div>
        <FighterHud name={opponentName} energy={battle.cpuEnergy} wins={battle.cpuWins} action={battle.cpuDisplayAction} />
      </header>

      <div className="battle-stage" aria-hidden={battle.isRoundIntro}>
        <img className="battle-enemy" src={opponentImage} alt="적 캐릭터" draggable={false} onError={isBeatPose ? ({ currentTarget }) => { currentTarget.onerror = null; currentTarget.src = IMAGE_ASSET_PATHS.battle.opponentActions.default; } : undefined} />
        <img className="battle-hands" src={playerImage} alt="플레이어 캐릭터" draggable={false} onError={({ currentTarget }) => { if (!currentTarget.src.endsWith(fallback)) currentTarget.src = fallback; }} />
        {battle.beatIndex === 2 ? <img className="battle-enemy battle-enemy-arm" src={IMAGE_ASSET_PATHS.battle.beatPoses.enemyBeat2RightArm} alt="" draggable={false} onError={({ currentTarget }) => { currentTarget.hidden = true; }} /> : null}
        {feedback ? <p key={battle.roundNumber + ":" + battle.turnNumber + ":" + feedback} className={"turn-feedback feedback-" + (battle.turnOutcome ?? "draw")} role="status">{feedback}</p> : null}
      </div>

      <div className="battle-controls" aria-label="행동 선택">
        <div className="action-group action-group--left">{LEFT_ACTIONS.map(actionButton)}</div>
        <div className="action-group action-group--right">{RIGHT_ACTIONS.map(actionButton)}</div>
      </div>
      <span className="sr-only" role="status">{battle.lockedPlayerAction ? ACTION_LABELS[battle.lockedPlayerAction] + (inputPending ? " 확인 중" : " 선택 완료") : ""}</span>
      {battle.isRoundIntro ? <BattleFrame.RoundIntroOverlay label={battle.roundNumber + " 라운드"} /> : null}
    </BattleFrame>
  );
}
