import type { Action, BattleState } from "./game.js";

export const RULE_VERSION = "clapping-2beat-v2";
export type OnlineMode = "room" | "quick";
export type OnlineStatus = "lobby" | "queue" | "room" | "ready" | "battle" | "result";

/** All battle fields are oriented to the recipient: cpu means the opponent. */
export interface OnlineSnapshot {
  status: OnlineStatus;
  mode: OnlineMode | null;
  roomCode: string | null;
  matchId: string | null;
  turnId: string | null;
  battle: BattleState | null;
  selfName: string;
  opponentName: string;
  ready: [boolean, boolean];
  rematch: [boolean | null, boolean | null];
  serverTime: number;
  phaseStartedAt: number | null;
  deadline: number | null;
  inputDeadline: number | null;
  paused: boolean;
  reconnectDeadline: number | null;
  resultSeq: number;
  stateSeq: number;
  reason: string | null;
}

export type ClientMessage =
  | { type: "hello"; ruleVersion: string; token?: string; lastResultSeq?: number; matchId?: string | null }
  | { type: "create_room" }
  | { type: "join_room"; code: string }
  | { type: "queue_join" }
  | { type: "ready" }
  | { type: "leave" }
  | { type: "action"; matchId: string; turnId: string; action: Action }
  | { type: "ack"; matchId: string; resultSeq: number }
  | { type: "rematch"; accept: boolean }
  | { type: "visibility"; hidden: boolean }
  | { type: "ping"; sentAt: number };

export type ServerMessage =
  | { type: "welcome"; token: string; playerId: string; ruleVersion: string; serverTime: number }
  | { type: "state"; snapshot: OnlineSnapshot }
  | { type: "result"; snapshot: OnlineSnapshot }
  | { type: "action_ack"; matchId: string; turnId: string; action: Action }
  | { type: "error"; code: string; message: string }
  | { type: "replaced" }
  | { type: "pong"; sentAt: number; serverTime: number };
