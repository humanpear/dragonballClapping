# 드래곤볼 쎄쎄쎄

4박자 안에서 행동 하나를 고르는 게스트 대전 웹게임. CPU, 6자리 방 코드, 빠른 대전을 지원한다. 먼저 3라운드를 이기면 매치 승리다.

**플레이:** [dragonball-clapping.vercel.app](https://dragonball-clapping.vercel.app)

Vercel에서 화면과 PvP WebSocket을 제공하고 Upstash Redis에서 대전 상태를 공유한다. 친구들은 각자 이 주소에 접속하면 되며, 개발 PC의 서버나 임시 터널을 실행할 필요가 없다.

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

CI에서는 Redis 8을 실행하고 실제 Redis를 사용하는 통합·명령 사용량 테스트도 수행한다. 로컬에서 `REDIS_TEST_URL`을 지정하지 않으면 해당 테스트 9개는 건너뛴다. 공개 배포의 검사 결과와 범위는 [최종 검증 기록](docs/FINAL_VERIFICATION.ko.md)에 남긴다.

## 배포

현재 운영 서비스는 **Vercel**이다. 기존 `dragonball-clapping` 프로젝트가 `codex/always-on-pvp` 브랜치를 Production으로 추적한다. Node 24 Function과 Redis는 Tokyo에 두며, Production과 Preview의 방·큐는 Redis namespace로 분리한다. 설정과 공개 검증 절차는 [Vercel 배포 문서](docs/DEPLOYMENT_VERCEL.ko.md)를 참고한다.

Vercel Hobby의 WebSocket 연결 수명에 맞춰 자동 재연결하고 공유 저장소에서 같은 매치를 복구한다. Upstash Free의 월 50만 명령을 초과하면 Redis 요청이 오류를 반환하여 PvP 이용이 제한된다. Vercel과 Upstash의 사용량을 확인한다. [무료 한도 정책](https://upstash.com/docs/redis/help/faq)

로컬 단일 서버를 Docker로 실행하는 방법도 제공한다.

```sh
docker build -t dragonball-clapping .
docker run --rm -p 8787:8787 dragonball-clapping
```

Docker 단일 서버를 외부에 공개할 때는 HTTPS 프록시가 `/ws`의 WebSocket upgrade를 전달해야 한다. 로컬 실행 환경은 [서버 문서](server/README.md)를 참고한다.

`npm start`와 Docker의 기본 로컬 서버는 메모리 방식이며, Vercel 배포는 별도의 Redis 분산 서버 진입점을 사용한다. 과거에 준비한 `render.yaml`과 [Render 배포 참고안](docs/DEPLOYMENT.ko.md)은 현재 운영에 사용하지 않는다.
