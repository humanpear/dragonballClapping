# Image Asset Spec (Updated)

아래 경로는 현재 코드(`client/src/game/assetPaths.ts`)와 1:1로 맞춘 최종 경로다.

## 1) 시작 화면

1. 배경(시작/로비 공용)
- `public/images/shared/start-lobby-bg-desktop.png`
- `public/images/shared/start-lobby-bg-mobile.png`

2. 타이틀
- `public/images/start/title-dragonball-clapping.png`

3. 시작 버튼
- `public/images/start/start-button-desktop.png`
- `public/images/start/start-button-mobile.png`

## 2) 로비 화면

1. 타이틀("모드 선택")
- `public/images/lobby/title-mode-select.png`

2. PC 버튼
- `public/images/lobby/buttons/desktop-quick-match.png`
- `public/images/lobby/buttons/desktop-vs-cpu.png`
- `public/images/lobby/buttons/desktop-create-room.png`
- `public/images/lobby/buttons/desktop-join-room.png`

3. 모바일 버튼
- `public/images/lobby/buttons/mobile-quick-match.png`
- `public/images/lobby/buttons/mobile-vs-cpu.png`
- `public/images/lobby/buttons/mobile-create-room.png`
- `public/images/lobby/buttons/mobile-join-room.png`

## 3) 배틀 화면

### 3-1. 배경/라운드 진입

1. 배경
- `public/images/battle/background-desktop.png`
- `public/images/battle/background-mobile.png`

2. 라운드 진입 플레이트
- `public/images/battle/round-intro-plate.png`

### 3-2. 상단 HUD (승패 + beat)

1. 승패 슬롯
- `public/images/battle/top/result-slot-empty.png`
- `public/images/battle/top/result-slot-win.png`
- `public/images/battle/top/result-slot-lose.png`

2. beat 표시
- `public/images/battle/top/beat-3.png`
- `public/images/battle/top/beat-2.png`
- `public/images/battle/top/beat-1.png`
- `public/images/battle/top/beat-vs.png`

### 3-3. 행동 이미지

1. 적 행동
- `public/images/battle/opponent-actions/enemy-default.png`
- `public/images/battle/opponent-actions/enemy-ki.png`
- `public/images/battle/opponent-actions/enemy-attack.png`
- `public/images/battle/opponent-actions/enemy-guard.png`
- `public/images/battle/opponent-actions/enemy-kamehameha.png`
- `public/images/battle/opponent-actions/enemy-teleport.png`

2. 내 행동
- `public/images/battle/player-actions/player-ki.png`
- `public/images/battle/player-actions/player-attack.png`
- `public/images/battle/player-actions/player-guard.png`
- `public/images/battle/player-actions/player-kamehameha.png`
- `public/images/battle/player-actions/player-teleport.png`

3. 좌/우 액션바 아이콘(공용)
- `public/images/battle/icons/ki.png`
- `public/images/battle/icons/attack.png`
- `public/images/battle/icons/guard.png`
- `public/images/battle/icons/kamehameha.png`
- `public/images/battle/icons/teleport.png`

## 4) Beat1/Beat2 전용 동작 이미지

1. 적 캐릭터 본체
- `public/images/battle/opponent-actions/enemy-beat1.png`
- `public/images/battle/opponent-actions/enemy-beat2.png`

2. Beat2 적 캐릭터 오른팔 오버레이
- `public/images/battle/opponent-actions/enemy-beat2-right-arm.png`

3. 플레이어 캐릭터
- `public/images/battle/player-actions/player-beat1.png`
- `public/images/battle/player-actions/player-beat2.png`
- `player-beat2-mobile.png`는 아직 없으므로 런타임에서 요청하지 않는다.

Beat1은 적 캐릭터 단일 이미지를 사용한다. Beat2의 적 오른팔 오버레이는
적 캐릭터 본체와 **동일한 이미지 크기와 동일한 투명 캔버스 여백**으로
제작한다. 오른팔 이외의 영역은 투명해야 한다. Beat2 화면에서는
`적 본체 → 플레이어 → 적 오른팔` 순서로 겹쳐 표시된다.

현재 모바일과 PC는 `player-beat2.png`의 같은 포즈를 공유하고 레이아웃에서
크기를 조정한다. 전용 모바일 포즈가 추가되면 파일과 자산 경로를 함께 갱신한다.

## 전송용 이미지와 로딩

PNG는 제작 원본으로 보존하며, 화면에서는 같은 위치에 생성한 `.webp`를 사용한다.
`npm run optimize:images`로 다시 생성한다. 메뉴/전투 배경은 PC 최대 폭 1920px,
모바일 최대 폭 960px로 비율을 유지해 줄이고, 투명 캐릭터·포즈·버튼은 원래
크기의 무손실 WebP로 인코딩한다. `public/images/optimized-manifest.json`에
원본/전송본의 크기와 용량을 기록한다.

전투 프리로드는 현재 기기에 맞는 배경만 받으며, 중복 포즈 요청을 합친다.
한 요청이 실패하거나 4초를 넘겨도 게임 입장을 막지 않고 다음 입장 때 재시도한다.
자산 경로 존재 검사는 `npm run verify:game-assets`로 실행한다.

## 5) 비트/판정 규칙 변경 메모

1. 입력은 Beat1~Beat2까지만 허용
2. Beat2 종료 시 입력 확정/잠금
3. Beat1과 Beat2는 상단 숫자 카운트 대신 각 Beat 전용 캐릭터 이미지 표시
4. Beat3은 양측 행동 이미지 표시
5. Beat4는 상호 판정 결과 표시
6. Beat4 결과가 무승부면 다음 턴 진행
7. Beat4 결과에 승패가 나면 상단 승리 반영 후 다음 라운드로 진행
