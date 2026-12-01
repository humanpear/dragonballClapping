# Vercel PvP 배포

배포 및 공식 문서 확인일: 2026-12-02. **[dragonball-clapping.vercel.app](https://dragonball-clapping.vercel.app)에 실제 Production 배포를 완료했다.** 로그인하지 않은 요청에서 Redis 상태 확인이 HTTP 200을 반환하고 검증한 코드 커밋이 일치했다. 최종 코드의 공개 브라우저 검사 13개가 통과했으며, 자세한 검사 결과와 범위는 하단에 기록한다.

## 배포 구조

Vite로 빌드한 게임 화면·이미지·음악은 Vercel에서 제공하고, PvP 연결은 Node 24 Vercel Function이 처리한다. 방·빠른 대전 대기열·게스트 세션·대전 상태는 Redis에서 공유한다. PC에서 개발 서버를 실행할 필요가 없다.

Vercel은 WebSocket을 지원하지만 연결별로 다른 Function 인스턴스를 사용할 수 있다. 따라서 한 프로세스의 메모리에만 방과 대전을 저장하는 서버를 그대로 배포하지 않는다. 서버 인스턴스 간 상태 공유와 재접속 복구가 배포의 전제다. [Vercel WebSockets](https://vercel.com/docs/functions/websockets)

| 항목 | 설정 |
|---|---|
| 기존 Vercel 프로젝트 | `dragonball-clapping` |
| Git 저장소 / Production 브랜치 | `humanpear/dragonballClapping` / `codex/always-on-pvp` |
| 프로젝트 Root Directory | 저장소 루트. `client`로 제한하지 않음 |
| Framework Preset | Other (`framework: null`) |
| Node.js | 루트 `package.json`의 `engines.node: "24.x"` |
| 정적 결과물 | `client/dist` |
| WebSocket 진입점 | 루트 `api/ws.ts` |
| 공개 WebSocket 경로 | `/ws`를 `/api/ws`로 rewrite |
| 실행 모델 | Fluid Compute |
| Function 최대 실행 시간 | Hobby에서 300초 |
| 상태 저장소 | Upstash Redis Free, Production·Preview에 연결 |
| 리전 | Vercel `hnd1`, Redis Tokyo |

Node 버전은 `>=24` 대신 `24.x`로 고정한다. Vercel의 `engines.node` 설정은 대시보드에서 선택한 버전보다 우선한다. [Node.js 버전](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions)

## 저장소 설정

저장소 루트의 `vercel.json`은 다음 구성을 사용한다.

```json
{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "framework": null,
  "fluid": true,
  "installCommand": "npm ci && npm --prefix server ci && npm --prefix client ci",
  "buildCommand": "npm run build",
  "outputDirectory": "client/dist",
  "functions": {
    "api/ws.ts": {
      "maxDuration": 300
    }
  },
  "regions": ["hnd1"],
  "rewrites": [
    { "source": "/ws", "destination": "/api/ws" },
    { "source": "/health", "destination": "/api/ws" }
  ],
  "headers": [
    {
      "source": "/",
      "headers": [{ "key": "Cache-Control", "value": "no-cache" }]
    },
    {
      "source": "/assets/(.*)",
      "headers": [{ "key": "Cache-Control", "value": "public, max-age=31536000, immutable" }]
    }
  ]
}
```

`/health`는 같은 Function에서 Redis 연결까지 확인하고, 연결할 수 없으면 503을 반환한다. SPA fallback을 추가할 때는 `/api`와 `/ws` 요청이 `index.html`로 바뀌지 않도록 먼저 처리한다. Vercel Function과 Redis를 Tokyo에 두어 상태 저장소 왕복 거리를 줄인다. [설정 명세](https://vercel.com/docs/project-configuration/vercel-json), [Function 리전](https://vercel.com/docs/functions/configuring-functions/region)

`api/ws.ts`는 `server/src/vercel.ts`에서 생성한 HTTP 서버 객체를 기본 export한다. Vercel 진입점에서는 `listen()`을 호출하지 않는다. `/ws`와 `/api/ws` upgrade 경로를 허용하며 Origin을 검사한다. 공유 Redis 연결과 `DistributedOnlineService`는 첫 HTTP·WebSocket 요청에서 초기화한다. [Node 서버 WebSocket 예시](https://vercel.com/docs/functions/websockets)

Function 설정의 `runtime` 필드는 커뮤니티 런타임 패키지를 지정하는 용도이므로 `"runtime": "nodejs24.x"`를 넣지 않는다. 루트의 `api/*.ts` 파일은 Vercel의 Node 런타임으로 배포된다. `maxDuration`은 실제 진입점 파일을 키로 지정하며, Fluid의 메모리 크기는 `vercel.json`에서 설정하지 않는다. [Functions 설정](https://vercel.com/docs/project-configuration/vercel-json), [Node 런타임](https://vercel.com/docs/functions/runtimes/node-js)

## Redis 연결

Vercel Marketplace의 Redis 통합을 프로젝트에 연결한다. 아래는 무료 요금제를 제공하는 Upstash의 공식 절차를 이 프로젝트에 적용한 것이다.

1. 프로젝트의 Storage에서 Create Database를 열거나 [Upstash Marketplace](https://vercel.com/marketplace/upstash)에서 Install을 선택한다.
2. 기존 Upstash 계정을 연결하거나 Vercel이 관리하는 새 계정을 선택한다.
3. Redis 제품을 선택하고 데이터베이스 이름·주 리전·**Free** 요금제를 확인한다. 유료 요금제를 선택한 것으로 가정하지 않는다.
4. 데이터베이스를 기존 `dragonball-clapping` 프로젝트의 Production 환경에 연결한다.
5. 프로젝트 환경 변수에 Redis 연결 정보가 주입됐는지 확인하고 재배포한다. 실제 값은 문서·스크린샷·로그·Git에 남기지 않는다.

Marketplace는 연결 정보를 프로젝트 환경 변수에 넣으며, 새 환경 변수는 재배포부터 적용된다. Vercel 관리 계정을 쓰면 데이터베이스 생성과 연결을 Vercel에서 관리할 수 있다. [Upstash 통합 가이드](https://upstash.com/docs/redis/howto/vercelintegration), [Vercel Redis](https://vercel.com/docs/redis)

이미 Vercel CLI로 프로젝트를 연결한 경우 `vercel integration add upstash`로도 같은 통합을 진행할 수 있다. 이 명령은 리소스를 생성하고 환경 정보를 로컬 `.env.local`에도 내려받을 수 있으므로 해당 파일을 커밋하지 않는다. [Vercel 공식 Redis 연결 예시](https://vercel.com/kb/guide/github-agent-vercel-connect)

| 환경 변수 | 용도 |
|---|---|
| `REDIS_URL` | 서버에서 사용하는 TLS TCP Redis 연결 문자열. 통합이 자동 주입 |
| `KV_URL` | `REDIS_URL`이 없을 때 사용하는 호환용 연결 문자열 |
| `VITE_WS_URL` | 같은 배포 주소의 `/ws`를 사용하면 설정하지 않음 |
| `ALLOWED_ORIGINS` | 다른 도메인의 게임 화면을 허용해야 할 때만 정확한 Origin 목록 지정 |
| `PVP_REDIS_PREFIX` | 필요할 때만 Redis 키 namespace를 직접 지정. 기본값은 환경별 자동 분리 |

REST 전용 URL과 토큰은 TCP Redis 클라이언트의 연결 문자열을 대신할 수 없다. 클라이언트용 `VITE_` 변수에 Redis 비밀번호를 넣지 않는다. 기본 namespace는 `clapping:<ruleVersion>:production`이며 Production 재배포 사이에 유지된다. Preview는 환경명과 브랜치 주소 해시로 분리하므로 같은 Redis를 연결해도 운영 방·큐와 섞이지 않는다. `PVP_REDIS_PREFIX`를 직접 지정할 때도 이 분리를 유지한다.

## 연결 수명과 비용

Fluid Compute는 새 프로젝트에서 기본 활성화되지만 이 프로젝트에서도 `fluid: true`를 명시한다. 대시보드에서는 Functions Settings에서 상태를 확인할 수 있다. [Fluid Compute](https://vercel.com/docs/fluid-compute)

Hobby Function의 최대 실행 시간은 300초이고, WebSocket도 해당 실행 시간이 끝나면 닫힌다. 사용자가 5분 넘게 방에서 기다리거나 대전해도 자동 재접속으로 같은 세션과 결과 순번을 복원해야 한다. 이를 15초 재접속 유예와 함께 실제 공개 주소에서 검사한다. [실행 시간 제한](https://vercel.com/docs/functions/configuring-functions/duration)

Upstash Free는 확인일 기준 월 500,000 명령, 저장 공간 250MB, 전송량 10GB를 포함한다. **월 명령 한도를 넘으면 Redis 요청이 오류를 반환하므로 PvP 이용이 제한된다.** 이를 무제한 상시 접속 보장으로 해석하지 않는다. Vercel Functions의 사용량도 별도 집계되며, 두 서비스의 사용량 화면에서 확인한다. [Upstash 요금제](https://upstash.com/pricing/redis), [무료 한도 초과 정책](https://upstash.com/docs/redis/help/faq), [Vercel Functions 사용량](https://vercel.com/docs/functions/usage-and-pricing)

2026-12-02 모든 검증 후 Upstash 관리 화면에서 이번 달 약 **28만/50만 명령 사용·약 22만 잔여**, 비용 **US$0.00**을 확인했다. 검증 트래픽이 포함된 반올림 표시값이며 무료 요금제를 유지했다.

무료 Redis는 최소 30일 동안 사용하지 않으면 경고 이메일 후 보관 처리될 수 있다. 장기간 쉬었다가 다시 이용할 때는 데이터베이스 상태와 공개 `/health`를 확인한다. [미사용 데이터베이스 정책](https://upstash.com/docs/redis/help/faq)

Lua를 사용한다고 스크립트 전체가 명령 한 개로 계산되는 것은 아니다. Upstash는 `EVAL` 자체와 실행한 `redis.call`·`redis.pcall`을 각각 집계한다. `AUTH`, `HELLO`, `RESET`, `PING`, `SELECT`, `QUIT`, `INFO`, `CONFIG`, `COMMAND`는 무료다. 실제 Redis 테스트의 `INFO commandstats` 전후 측정도 이 무료 명령을 제외하고 Lua 내부 호출을 포함한다. [명령 집계 방식](https://upstash.com/docs/redis/overall/billing)

게임 서버의 25ms 타이머를 그대로 Redis 왕복 호출로 바꾸면 명령량이 빠르게 늘어난다. 예를 들어 활성 시간 내내 25ms마다 명령 하나를 보낸다고 가정하면 시간당 144,000개다. 입력·턴 경계·세션 변경 등 실제 상태 변경과 필요한 heartbeat 기준으로 저장하고, 접속자가 없는 동안 불필요한 반복 조회를 중지한다. 이 수치는 예산 설명을 위한 계산이며 실제 측정 결과가 아니다.

### 명령 사용량 측정

최종 코드 `0d3ec23`의 전용 Redis 8 CI에서 무료 관리 명령을 제외한 `INFO commandstats` 증가량을 측정했다. 한 번의 `EVAL` 안에서 `GET` 7회를 실행하는 교정 검사는 총 8회로 집계되어 Lua 내부 명령이 포함됨을 확인했다.

| 측정 구간 | 실제 Redis 명령 수 |
|---|---:|
| 인증·동기화된 독립 게이트웨이 2개에서 시계 ping 40개 | 0 |
| 입력 접수→상태 읽기→출력 2개를 포함한 commit→출력 읽기 20회 | 621 (회당 31.05) |

두 번째 측정에는 `EVAL` 80회와 Lua 내부 호출, 최초 호환 처리 조회 1회가 포함된다. 별도의 메모리 저장소 계측에서도 같은 시계 ping 구간의 저장소 메서드 호출이 360회에서 0회로 줄었다. **대전 전체의 Redis 사용량이 0이라는 뜻은 아니다.** 행동 입력, 상태 전환, 생존 확인과 결과 저장에는 계속 명령이 필요하다. 서버는 실제 입력의 유효 시간을 계속 Redis 시각으로 판단한다. 시계 응답에만 최신 공유 시각을 바탕으로 한 짧은 캐시를 사용하며, 처리되지 않은 입력이 있는 경우에는 저장소 경로를 유지한다.

수치의 근거는 [최종 Redis 포함 CI 로그](https://github.com/humanpear/dragonballClapping/actions/runs/46764003441)의 `REDIS_COMMAND_USAGE`와 `REDIS_COMMANDS_PER_CYCLE`, 메모리 비교 자료 `test-results/pvp-store-calls.json`이다. 이 측정은 정해진 요청 구간의 회귀 검사이며 월간 실제 이용 가능 시간을 예측한 수치가 아니다.

## 배포 및 검증

1. 로컬 린트·단위 테스트·빌드를 실행한다. 분산 상태를 수정했다면 서로 다른 서버 인스턴스를 사용하는 테스트도 통과해야 한다. 실제 Redis 8 통합 테스트는 `REDIS_TEST_URL`을 제공한 환경에서 실행한다. 해당 변수가 없으면 `server/src/redisStore.test.ts`의 테스트는 건너뛴다.
2. 기존 프로젝트 연결, Root Directory, Node 24, 환경 변수, Redis 리전과 namespace를 확인한다.
3. Vercel에 배포하고 빌드 로그에서 `api/ws` Function과 `client/dist`가 모두 포함됐는지 확인한다.
4. 실제 생성된 배포 URL과 Production 도메인을 기록한다. 서비스 이름으로 URL을 추측하지 않는다.
5. `vercel inspect <배포 URL> --json`에서 Function의 `timeout`이 300인지 확인한다. [배포 설정 확인](https://vercel.com/docs/functions/configuring-functions/duration)
6. 로그인하지 않은 브라우저에서도 Production 주소의 화면과 WebSocket에 접속되는지 확인한다. Vercel 계정으로 로그인된 테스트 창의 성공만으로 친구 접속을 보장하지 않는다.
7. 다음 검증을 배포된 주소에 실행하고 결과를 기록한다.

공개 주소의 기본 E2E는 저장소 루트 PowerShell에서 실행한다. 이 명령은 로컬 게임 서버가 아닌 지정한 서버를 대상으로 한다.

```powershell
$env:E2E_BASE_URL = 'https://dragonball-clapping.vercel.app'
node scripts/run-e2e.mjs --output .cache/vercel-e2e
```

### 화면·CPU 검사

- PC와 모바일 세로에서 첫 화면·로비·CPU 대전·결과 화면을 확인한다.
- 이미지·음악의 404와 콘솔 오류가 없어야 한다.
- Beat1·2 최초 입력 확정, Beat3 공개, CPU 3승 종료와 재시작을 확인한다.

### PvP 검사

- 독립된 두 게스트 세션으로 방 생성·6자리 코드 참가·양측 Ready·대전 종료·리매치를 확인한다.
- 빠른 대전에서 매칭·취소·기권·재매칭을 확인한다.
- 입력 공개 전 상대 행동이 노출되지 않고 양측 결과·점수·에너지가 일치해야 한다.
- 새로고침과 일시 단절 후 같은 매치 복구, 15초 이상 단절의 기권 처리를 확인한다.
- 서로 다른 서버 인스턴스에 접속한 두 사용자도 같은 방과 대기열을 사용해야 한다.

### 5분 경계·재배포 검사

- 대기 중 및 대전 중 각각 300초 경계를 넘긴다. 연결이 갱신돼도 방·점수·확정 입력이 복구돼야 한다.
- 재접속 시 마지막 `resultSeq` 이후 결과를 반영하고 중복 판정이나 중복 에너지 차감이 없어야 한다.
- 진행 중 대전과 별개로 새 배포에 접속한 플레이어를 확인한다. 구·신 배포가 함께 살아 있는 동안의 Redis 상태 호환성을 검사한다.
- 호환되지 않는 `ruleVersion`은 입장을 거부하고 업데이트 안내를 보여야 한다.

## 실제 배포 기록

2026-12-02에 확인한 실제 배포 상태다. Git 저장소 연결을 복구하고 `codex/always-on-pvp`를 Production 추적 브랜치로 설정했다.

| 항목 | 값 |
|---|---|
| 검증한 코드 커밋 | `0d3ec23342bb4c43bf4778e4979f8f4625917074` |
| 코드 검증 Vercel Deployment ID | `dpl_F9njzjpLCXt3zK5rjq4DjiQpHMoc` |
| Production URL | [dragonball-clapping.vercel.app](https://dragonball-clapping.vercel.app) |
| Function | `api/ws`, Node 24, HND1, 최대 300초 |
| Redis 제공자 / 요금제 / 주 리전 | Upstash / Free / Tokyo, 생성·프로젝트 연결 완료 |
| 실제 사용 환경 변수명 / namespace | `REDIS_URL` 우선, `KV_URL` 호환 / Production·Preview 자동 분리 |
| 인증 없는 공개 `/health` | HTTP 200, `transport: redis-websocket`, 검사 시 위 코드 커밋과 `revision` 일치 |
| 최종 코드 CI | 서버 73/73·클라이언트 92/92·Docker E2E 13/13 통과 (E2E 57.5초) |
| 공개 주소 E2E | `0d3ec23`에서 13/13 통과, 1.9분. 자료: `.cache/vercel-final-e2e/` |
| 모바일·PC 화면 | 360×640·390×844·844×390·1366×768에서 중앙 정렬·버튼 경계·CPU 터치 입력 회귀 검사 통과. 게스트 교체 후 모바일 및 PC 캡처 직접 확인 |
| 로비 PvP 메뉴 | 공개 화면의 빠른 대전·방 만들기·참가하기 활성화 확인, `준비중` 표시 없음 |
| 최종 코드 300초 경계 검사 | 371.078초 관찰 통과, 자연 종료 후 439/1,203ms에 같은 매치로 자동 복구 |
| Redis 명령 절감 | 실제 Redis에서 시계 ping 40개 구간 0회, 상태 저장·출력 전달 20회 구간 621회 확인 |
| 독립 인스턴스 PvP | 실제 Redis CI에서 서로 다른 RedisStore·게이트웨이 복구 통과 |

근거: [최종 코드 CI](https://github.com/humanpear/dragonballClapping/actions/runs/46764003441), [코드 검증 배포](https://vercel.com/humanpears-projects/dragonball-clapping/F9njzjpLCXt3zK5rjq4DjiQpHMoc). 이후 문서만 수정한 커밋이 Production에 배포돼도 이 표는 기능 검증에 사용한 코드와 배포를 가리킨다.

### 최종 코드의 장시간 PvP 관찰

`0d3ec23` 공개 주소를 371.078초 동안 검사했다. 방 대전 3:0 종료·양측 리매치를 마친 뒤 새 방에서 335.044초를 진행했다. 두 플레이어의 기·점수·마감 시각을 포함한 상태 비교 904회가 일치했으며 프로토콜 오류는 0건이었다.

두 WebSocket은 약 309.645/309.501초에 자연 종료됐다. 각각 439/1,203ms 뒤 같은 게스트·매치·결과 순번 130으로 자동 복구됐다. 추가 강제 단절도 455ms 뒤 복구됐으며 결과 순번 141→142로 대전이 계속 진행됐다. 양측 RTT 중앙값은 45/43ms, 95백분위는 64/69ms였다. 실제 검사 경로의 관찰값이며 모든 사용자의 지연을 보장하지 않는다.

자료는 `test-results/live-pvp-final.json`이다. 검사 종료 후 테스트 방과 연결을 정리했다.

### 초기 배포의 장시간 PvP 관찰

`0323e90` 공개 주소에서 약 372초를 관찰했다. 방 대전 3:0 종료와 양측 리매치를 마친 뒤 새 방에서 335.053초를 진행했다. 양측 상태 비교 897회가 일치했고 프로토콜 오류는 0건이었다. WebSocket은 약 312.760/312.652초에 자연 종료됐으며 461/437ms 뒤 같은 게스트·매치·결과 순번 129로 복구됐다. 별도의 강제 연결 종료도 428ms 뒤 복구되어 결과 순번 140에서 141로 이어졌다.

관찰한 양측 왕복 지연은 중앙값 57/56ms, 95백분위 74/69ms였다. 측정 자료는 `test-results/live-pvp-production.json`이다. 이는 초기 배포의 이력이며 최종 코드의 검사를 대신하지 않는다. 지연 수치는 해당 검사 경로의 관찰값이며 모든 사용자 환경을 보장하지 않는다.

### 개발 PC와의 독립성

공개 주소는 Vercel의 정적 파일과 HND1 Function에 연결되며 대전 상태는 Upstash Redis에 저장된다. 로컬 게임 서버 포트 8787·4173에 listener가 없는 상태에서 공개 `/health`가 정상 응답하는 것을 확인했다. 운영 주소는 `localhost`, PC LAN 주소나 임시 터널을 가리키지 않는다.

이 구성은 개발 PC를 서버로 사용하지 않으므로 PC가 꺼져 있어도 친구들은 공개 주소로 접속할 수 있다. **PC 전원을 실제로 종료하는 시험은 하지 않았다.** 공개 대전 검사 중 PC는 테스트 클라이언트 역할만 한다. 무료 서비스의 사용량 한도와 제공자 장애까지 없는 것으로 보장하는 설명은 아니다.
