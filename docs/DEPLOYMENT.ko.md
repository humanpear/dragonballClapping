# Render 배포 참고안 — 현재 미사용

작성일: 2026-12-02 (한국 시간).

**현재 게임은 [Vercel 공개 주소](https://dragonball-clapping.vercel.app)에서 운영한다.** 사용자가 Vercel 계정 배포를 선택했으며 Render 서비스는 생성하지 않았다. 실제 구성과 검증 결과는 [Vercel 배포 문서](DEPLOYMENT_VERCEL.ko.md)를 따른다.

아래 내용은 `render.yaml`에 준비했던 단일 Node 서버 배포안과 당시 검증 이력이다. 현재 운영 설정이나 추가 승인을 기다리는 작업이 아니다. 문서에 기재된 단일 프로세스·메모리 저장 제약은 이 Render/Docker 방식에 해당하며, 현재 Vercel의 Redis 공유 상태 구성에는 적용되지 않는다. 비용 정보도 작성 당시 참고값이다.

## 배포 구성

| 항목 | 설정 |
|---|---|
| Git 저장소 | `https://github.com/humanpear/dragonballClapping` |
| 배포 브랜치 | `codex/always-on-pvp` |
| Blueprint | 저장소 루트 `render.yaml` |
| 서비스 이름 | `dragonball-clapping-pvp` |
| 서비스 종류 | Web Service, Docker |
| Dockerfile / 빌드 컨텍스트 | `./Dockerfile` / 저장소 루트 `.` |
| 리전 | Singapore |
| Compute | `0.5c-512mb`: 0.5 CPU, 512 MB |
| 인스턴스 | 1개, 수평 자동 확장 사용 안 함 |
| 상태 확인 | `/health` |
| 자동 배포 | `off`: 일반 push만으로 실행 중 매치가 끊기지 않도록 수동 배포 |
| 환경 변수 | `NODE_ENV=production`, `HOST=0.0.0.0`; `PORT`는 플랫폼 제공값 사용 |
| 주소 | Render가 발급한 HTTPS `onrender.com` 주소 |

설정 필드는 [Render Blueprint 명세](https://render.com/docs/blueprint-spec), 리전은 [Render 지역 목록](https://render.com/docs/regions)을 기준으로 작성했다. 별도의 프론트엔드 서비스나 데이터베이스는 만들지 않는다. Dockerfile이 클라이언트를 빌드하고 Node 서버가 같은 주소에서 화면·이미지·음악·`/ws`를 제공한다.

공개 WebSocket은 `wss://배포주소/ws`를 사용한다. 클라이언트가 접속 주소에서 자동으로 결정하므로 `VITE_WS_URL`을 설정할 필요가 없다. 별도 프론트 주소를 사용하는 경우에만 `VITE_WS_URL`과 서버 `ALLOWED_ORIGINS`를 함께 설정한다. Render 웹 서비스는 공개 WebSocket을 지원한다. [공식 WebSocket 문서](https://render.com/docs/websocket)

## 비용과 상시 실행

2026-12-02 확인 기준 이 compute는 **월 US$7**이며 무료 Hobby workspace와 함께 사용할 수 있다. 이는 총 청구액의 상한이 아니다. 무료 compute는 일정 시간 미사용 시 중지되므로 이 설정에서 선택하지 않는다. [Render 가격표](https://render.com/pricing), [무료 서비스 제한](https://render.com/docs/free)

Hobby의 포함 outbound bandwidth는 월 5GB이며 초과 공개 인터넷 전송량은 **GB당 US$0.15**다. 게임 이미지·음악을 내려주는 HTTP 응답과 WebSocket 응답이 모두 포함된다. 세금, 선택한 workspace, 포함량 초과 빌드 시간 등은 계정 조건에 따라 별도다. 배포 전 Render의 결제 화면에서 최종 조건을 확인하고 Billing에서 사용량을 확인한다. [전송량 정책](https://render.com/docs/outbound-bandwidth), [최신 가격표](https://render.com/pricing)

## 최초 배포

1. 최신 게임 코드·이미지·오디오·`Dockerfile`·`render.yaml`을 배포 브랜치에 커밋하고 push한다. 기존 원격 HEAD에 없는 로컬 변경도 포함됐는지 확인한다. 비밀 키, `.env`, 로컬 캐시와 계정 정보는 올리지 않는다.
2. Render 계정에서 해당 GitHub 저장소 접근을 연결한다. 새 Blueprint에서 저장소와 `codex/always-on-pvp` 브랜치를 선택한다.
3. 위의 유료 compute·Singapore·인스턴스 1개·자동 배포 off를 확인하고 서비스를 생성한다. 기존 동명의 서비스가 있다면 새 서비스와 혼동하지 않는다.
4. Docker 빌드 및 첫 실행 로그를 확인한다. `client/dist`가 포함돼야 하며, 서버가 플랫폼 `PORT`에서 요청을 받아야 한다.
5. Render에서 실제 서비스 ID와 공개 HTTPS 주소를 복사해 기록한다. 주소를 서비스 이름에서 추측하지 않는다.
6. `/health`뿐 아니라 첫 화면·이미지·음악·WebSocket 연결과 아래 대전 검사를 확인한다.

추가 배포는 검사를 통과한 커밋을 Render의 Manual Deploy로 지정한다. `autoDeployTrigger: "off"`이므로 일반 Git push는 새 버전을 배포하지 않는다. 배포 방식은 [Render 배포 문서](https://render.com/docs/deploys)를 따른다.

## 운영 제약

서버 한 프로세스가 방·매칭 큐·대전을 메모리에 보유한다. **서버 재시작, 재배포, 인스턴스 교체 시 진행 중 대전은 종료되며 복구되지 않는다.** 15초 재접속 기능은 같은 서버 프로세스가 계속 실행되는 동안의 일시적인 사용자 연결 단절을 복구한다.

따라서 일반 운영은 인스턴스 1개로 유지하고 PM2 cluster·수평 자동 확장·다중 서버를 켜지 않는다. 프로세스가 둘이면 같은 코드의 방이나 대기열이 서로 다른 서버로 갈 수 있다. 재배포는 이용자가 적은 시간에 진행한다. Render의 HTTP 무중단 배포가 이 게임의 메모리 상태까지 보존하는 것은 아니다.

## 공개 주소 검증

저장소 루트의 PowerShell에서 실제 배포 주소를 넣는다. 이 명령은 로컬 게임 서버를 새로 실행하지 않고, 배포된 서버를 대상으로 테스트한다.

```powershell
$env:E2E_BASE_URL = 'https://YOUR-SERVICE.onrender.com'
Invoke-RestMethod "$env:E2E_BASE_URL/health"
node scripts/run-e2e.mjs --output .cache/render-e2e
```

검사 범위는 다음과 같다.

- 모바일 CPU 입력·Beat1·2·기 표시와 음소거 저장.
- 서로 다른 브라우저 세션의 방 코드 참가, 양측 Ready, 3승 종료, 반대 관점 점수와 양측 리매치.
- 빠른 대전 취소·재매칭·기권, 잘못된 코드의 오류 복구.
- 새로고침으로 같은 매치 복구.
- 실제 15초 연결 유예 동안 턴 정지 후 기권승.
- 실제 10초 Ready 미응답 후 방 유지와 다시 준비.
- 동일 게스트 세션의 새 접속이 이전 창을 무효화하고 대전 복구.

콘솔·네트워크 오류, 이미지 누락, 보안 연결 실패가 없는지 함께 확인한다. `/health`가 HTTP 200이어도 빌드된 게임 파일이 빠졌을 수 있으므로 상태 확인 응답만으로 배포 성공을 판단하지 않는다.

## PC와 독립적으로 운영되는지 확인

1. 배포 주소의 페이지와 WebSocket이 `localhost`, PC의 LAN 주소, `trycloudflare.com`을 사용하지 않는지 확인한다.
2. 이번 작업에서 시작한 **로컬 게임 서버와 임시 Cloudflare 터널만** 종료한다. 무관한 Node 프로세스나 다른 프로젝트 서버는 종료하지 않는다.
3. 로컬 서버의 `/health`가 더 이상 응답하지 않는 상태에서도 Render 주소가 응답하는지 확인한다.
4. Render 주소를 대상으로 위 E2E를 다시 실행하거나, 두 별도 브라우저에서 방 대전과 빠른 대전을 진행한다. 이 검사는 PC가 테스트 클라이언트로만 동작하고 게임을 호스팅하지 않는다는 근거다.
5. 최종적으로 PC를 끈 상태에서 친구들의 다른 기기 또는 휴대폰 데이터망으로 같은 주소에 접속해 대전할 수 있다. 에이전트가 PC를 임의로 종료하지는 않는다. 실제 전원 종료 시험 여부를 기록한다.

## 당시 준비 및 검증 기록

GitHub 배포 브랜치에 최신 게임 소스와 설정을 업로드했다. 커밋 `baa3788c8d3ffa794c071cb49dc746b168cd39e8`의 [Linux/Docker 검증 실행](https://github.com/humanpear/dragonballClapping/actions/runs/46748911415)이 성공했다. Ubuntu 24.04·Node 24에서 단위 테스트·lint·자산 검사, 실제 production Docker 빌드와 컨테이너 기동, 해당 컨테이너를 대상으로 한 브라우저 E2E 9개가 모두 통과했다(E2E 51.8초).

이는 클라우드 CI의 임시 검증 컨테이너이며 친구가 접속할 상시 호스팅 서비스는 아니었다. 검증 종료 후 CI 컨테이너는 종료됐다. 이후 배포 대상을 Vercel로 변경했으며, 이 작업에서 Render 서비스 생성이나 반복 과금은 시작하지 않았다.

| 항목 | 현재 상태 |
|---|---|
| Render 계정·과금 연결 | 이 배포에서 사용하지 않음 |
| 서비스 생성 | 미실행, Vercel로 대체 |
| 서비스 ID | 없음 |
| 공개 HTTPS 주소 | Render 주소 없음; 실제 주소는 Vercel 배포 문서 참조 |
| 배포 커밋 | Render 배포 없음 |
| 클라우드 Docker 빌드 | GitHub Linux runner에서 빌드·기동·E2E 9개 통과 |
| 배포 주소 E2E | 미검증 |
| 로컬 서버·터널 종료 후 대전 | 미검증 |
| 실제 PC 전원 종료 시험 | 미실행 |

로컬·임시 터널의 이전 검증과 이후 Vercel 배포 검증은 [최종 검증 기록](FINAL_VERIFICATION.ko.md)에 구분해 남겼다. 이 참고안을 Render 배포 완료 기록으로 해석하지 않는다.
