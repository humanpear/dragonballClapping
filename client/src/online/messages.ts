const REASONS: Record<string, string> = {
  ready_timeout: "준비 시간이 끝났어요.",
  room_expired: "방 코드가 만료됐어요.",
  host_left: "방장이 나갔어요.",
  opponent_left: "상대가 나갔어요.",
  rematch_declined: "다시 대전이 취소됐어요.",
  rematch_timeout: "다시 대전 시간이 끝났어요.",
  queue_background: "오랫동안 자리를 비워 매칭을 취소했어요.",
  forfeit: "기권으로 대전이 끝났어요.",
  disconnect_forfeit: "연결이 끊겨 대전이 끝났어요.",
  both_disconnected: "대전 연결이 종료됐어요.",
  session_expired: "이전 대전이 종료됐어요. 새 대전을 시작해 주세요."
};

export function onlineReason(reason: string | null | undefined): string | null {
  return reason ? REASONS[reason] ?? null : null;
}
