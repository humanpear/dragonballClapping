export const IMAGE_ASSET_PATHS = {
  shared: {
    startLobbyBackgroundDesktop: "/images/shared/start-lobby-bg-desktop.webp",
    startLobbyBackgroundMobile: "/images/shared/start-lobby-bg-mobile.webp"
  },
  start: {
    title: "/images/start/title-dragonball-clapping.webp",
    startButtonDesktop: "/images/start/start-button-desktop.webp",
    startButtonMobile: "/images/start/start-button-mobile.webp"
  },
  lobby: {
    titleModeSelect: "/images/lobby/title-mode-select.webp",
    buttonsDesktop: {
      quickMatch: "/images/lobby/buttons/desktop-quick-match.webp",
      vsCpu: "/images/lobby/buttons/desktop-vs-cpu.webp",
      createRoom: "/images/lobby/buttons/desktop-create-room.webp",
      joinRoom: "/images/lobby/buttons/desktop-join-room.webp"
    },
    buttonsMobile: {
      quickMatch: "/images/lobby/buttons/mobile-quick-match.webp",
      vsCpu: "/images/lobby/buttons/mobile-vs-cpu.webp",
      createRoom: "/images/lobby/buttons/mobile-create-room.webp",
      joinRoom: "/images/lobby/buttons/mobile-join-room.webp"
    }
  },
  battle: {
    backgroundDesktop: "/images/battle/background-desktop.webp",
    backgroundMobile: "/images/battle/background-mobile.webp",
    roundIntroPlate: "/images/battle/round-intro-plate.webp",
    topHud: {
      resultSlotEmpty: "/images/battle/top/result-slot-empty.webp",
      resultSlotWin: "/images/battle/top/result-slot-win.webp",
      resultSlotLose: "/images/battle/top/result-slot-lose.webp",
      beat3: "/images/battle/top/beat-3.webp",
      beat2: "/images/battle/top/beat-2.webp",
      beat1: "/images/battle/top/beat-1.webp",
      beatVs: "/images/battle/top/beat-vs.webp"
    },
    opponentActions: {
      default: "/images/battle/opponent-actions/enemy-default.webp",
      ki: "/images/battle/opponent-actions/enemy-ki.webp",
      attack: "/images/battle/opponent-actions/enemy-attack.webp",
      guard: "/images/battle/opponent-actions/enemy-guard.webp",
      kamehameha: "/images/battle/opponent-actions/enemy-kamehameha.webp",
      teleport: "/images/battle/opponent-actions/enemy-teleport.webp"
    },
    playerActions: {
      ki: "/images/battle/player-actions/player-ki.webp",
      attack: "/images/battle/player-actions/player-attack.webp",
      guard: "/images/battle/player-actions/player-guard.webp",
      kamehameha: "/images/battle/player-actions/player-kamehameha.webp",
      teleport: "/images/battle/player-actions/player-teleport.webp"
    },
    actionIcons: {
      ki: "/images/battle/icons/ki.webp",
      attack: "/images/battle/icons/attack.webp",
      guard: "/images/battle/icons/guard.webp",
      kamehameha: "/images/battle/icons/kamehameha.webp",
      teleport: "/images/battle/icons/teleport.webp"
    },
    mobileIconsGroup: "/images/battle/icons/mobile-icons-group.webp",
    beatPoses: {
      enemyBeat1: "/images/battle/opponent-actions/enemy-beat1.webp",
      enemyBeat2: "/images/battle/opponent-actions/enemy-beat2.webp",
      enemyBeat2RightArm:
        "/images/battle/opponent-actions/enemy-beat2-right-arm.webp",
      playerBeat1: "/images/battle/player-actions/player-beat1.webp",
      playerBeat2: "/images/battle/player-actions/player-beat2.webp",
      // Both layouts deliberately share this pose until separate mobile artwork exists.
      playerBeat2Mobile: "/images/battle/player-actions/player-beat2.webp"
    }
  }
} as const;

export const BGM_ASSET_PATHS = {
  menu: "/audio/bgm/menu.mp3",
  battle: "/audio/bgm/battle.mp3",
  // Reuse the existing theme as a one-shot result track; do not request a missing file.
  result: "/audio/bgm/menu.mp3"
} as const;

export const VIDEO_ASSET_PATHS = {
  shared: {
    startLobbyBackgroundDesktop: "/videos/shared/start-lobby-bg-desktop.mp4"
  }
} as const;

const BATTLE_COMMON_IMAGE_PATHS = [
  IMAGE_ASSET_PATHS.battle.roundIntroPlate,
  ...Object.values(IMAGE_ASSET_PATHS.battle.topHud),
  ...Object.values(IMAGE_ASSET_PATHS.battle.opponentActions),
  ...Object.values(IMAGE_ASSET_PATHS.battle.playerActions),
  ...Object.values(IMAGE_ASSET_PATHS.battle.actionIcons),
  ...Object.values(IMAGE_ASSET_PATHS.battle.beatPoses)
] as const;

export function getBattlePreloadImagePaths(isMobile = false): string[] {
  return [...new Set([
    isMobile ? IMAGE_ASSET_PATHS.battle.backgroundMobile : IMAGE_ASSET_PATHS.battle.backgroundDesktop,
    ...BATTLE_COMMON_IMAGE_PATHS,
    ...(isMobile ? [IMAGE_ASSET_PATHS.battle.mobileIconsGroup] : [])
  ])];
}
