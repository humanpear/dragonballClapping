# 드래곤볼 쎄쎄쎄

4박자 안에서 행동 하나를 고르는 게스트 대전 웹게임. CPU, 6자리 방 코드, 빠른 대전을 지원한다. 먼저 3라운드를 이기면 매치 승리다.

## 실행

Node.js 24 LTS를 기준으로 한다. 저장소 루트에서 최초 설치:

```sh
npm ci
npm --prefix server ci
npm --prefix client ci
npm run dev
```

개발 주소는 `http://localhost:5173`이다. 서버와 클라이언트를 함께 시작하며 `/ws`를 서버로 프록시한다. 같은 Wi-Fi의 휴대폰에서는 PC의 LAN 주소와 5173 포트로 접속한다. 방화벽에서 해당 포트가 허용되어야 한다.

빌드한 게임과 WebSocket을 같은 서버에서 제공하려면:

```sh
npm run build
npm start
```

`http://localhost:8787`을 열고 한쪽은 **방 만들기**, 다른 쪽은 **참가하기**에서 같은 코드를 입력한다. 두 플레이어가 준비하면 대전이 시작된다. **빠른 대전**은 접속 중인 다른 대기자를 찾는다. 두 사람은 각각 별도 브라우저 세션을 사용한다.

## 조작과 박자

| 행동 | 키 | 기 비용 |
|---|---|---:|
| 기 모으기 | D | 0, 공개 시 +1 |
| 공격 | F | 1 |
| 에네르기파 | Space | 2 |
| 막기 | J | 0 |
| 순간이동 | K | 1 |

클릭과 터치도 같은 동작이다. Beat1·2의 `2 → 1` 동안 최초 행동이 고정된다. Beat3에서 행동과 기를 공개하고 Beat4에서 결과를 보여 준다. 미입력은 기 모으기다. 한 박자는 1초에서 턴마다 35ms씩 줄어들어 최저 550ms가 되며, 라운드마다 초기화된다.

온라인에서는 서버가 시간·입력·판정을 관리한다. 준비와 리매치는 양측 동의가 필요하다. 연결이 끊기면 15초 동안 일시정지하며 새로고침과 일시적 단절에서 같은 대전으로 복구한다. 결과 공유·랭킹·계정은 MVP에 포함하지 않는다.

## 검증

```sh
npm test
npm run lint
npm run build
npm --prefix client run verify:game-assets
npm --prefix client run verify:bgm-assets
npx playwright install chromium
npm run test:e2e
```

E2E는 빌드된 게임을 임시 서버에서 실행한다. `E2E_BASE_URL`을 지정하면 해당 HTTPS 배포 주소의 두 브라우저를 연결해 같은 검사를 수행한다.

## 배포

상시 서버용 Render 설정은 루트 `render.yaml`에 있다. 배포 브랜치 `codex/always-on-pvp`의 Dockerfile을 사용하며, 싱가포르의 단일 유료 인스턴스와 수동 배포로 설정했다. 현재 연결·배포 상태와 공개 검증 절차는 [상시 배포 문서](docs/DEPLOYMENT.ko.md)를 참고한다.

```sh
docker build -t dragonball-clapping .
docker run --rm -p 8787:8787 dragonball-clapping
```

외부 공개 시 HTTPS 프록시가 `/ws`의 WebSocket upgrade를 전달해야 한다. 환경 변수와 복구 정책은 [서버 문서](server/README.md), 완료 범위와 검증 근거는 [최종 검증 기록](docs/FINAL_VERIFICATION.ko.md)을 참고한다.

현재 배포 단위는 **서버 프로세스 한 개**다. 방과 대전은 메모리에 보관되므로 프로세스 재시작 후에는 복구되지 않는다. 다중 인스턴스와 서버 재시작 복구는 공용 저장소를 추가하는 후속 작업이다.
