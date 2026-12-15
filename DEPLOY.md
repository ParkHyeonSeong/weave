# Weave 서버 배포 가이드

[English](DEPLOY.en.md) · [한국어](DEPLOY.md)

Docker와 Docker Compose가 설치된 리눅스 서버라면 어디서든 배포할 수 있습니다. 개발용 `make up-build`와는 다른 컴포즈 파일(`docker-compose.prod.yml`)과 설정 파일(`.env.production`)을 씁니다.

## 구조 한눈에

```
브라우저 ──https :443──▶ 서버 nginx ──http──▶ 127.0.0.1:13000  컨테이너 nginx
                        (인증서: certbot)                      ├─ /api → backend (FastAPI)
                                                               ├─ /    → frontend (Next.js)
                                                               └─ db (PostgreSQL) — 내부 네트워크 전용
```

- `make prod-deploy`가 띄우는 컴포즈 스택은 **HTTP 포트 하나**(`EXPOSE_PORT`, 기본 13000)만, 그것도 기본으로 `127.0.0.1`에만(`EXPOSE_BIND`) 엽니다. 백엔드·프론트엔드·DB는 외부에서 직접 닿지 않습니다.
- HTTPS는 **서버에 설치한 nginx**가 맡고, 인증서는 서버의 certbot이 발급·갱신합니다. 컴포즈 안에는 certbot이 없습니다(4단계).

## 사전 요구사항

- Linux 서버 (Ubuntu 22.04+ 권장), CPU 2코어 · RAM 2 GB · 디스크 10 GB 이상
- Docker Engine 24+, Docker Compose v2
- 호스트의 `openssl` 명령 — 배포 전 시작 확인에 쓸 임시 시크릿 생성용
- 도메인 1개 — A 레코드가 서버 IP를 가리키도록 설정
- 방화벽에서 80, 443 오픈. 13000은 열지 않습니다(서버 nginx만 접근)

## 배포 순서

### 1. 클론

```bash
git clone https://github.com/ParkHyeonSeong/weave.git /opt/weave
cd /opt/weave
```

### 2. 환경변수

```bash
cp .env.production.example .env.production
```

`.env.production`에서 반드시 채울 값:

```env
POSTGRES_PASSWORD=<강력한 랜덤 비밀번호>                       # openssl rand -hex 16
DATABASE_URL=postgresql+asyncpg://weave:<위와 같은 비밀번호>@db:5432/weave
JWT_SECRET_KEY=<openssl rand -hex 32>
ENCRYPT_KEY=<openssl rand -hex 32>
ALLOWED_ORIGINS=https://weave.example.com
NEXT_PUBLIC_API_URL=https://weave.example.com
EXPOSE_PORT=13000                                             # 서버 nginx가 넘겨줄 로컬 포트
```

> 시크릿이 비어 있거나 예제의 `CHANGE_ME` 플레이스홀더가 남아 있으면 백엔드가 `RuntimeError`로 시작을 거부합니다 — 약한 기본값으로 조용히 뜨는 것을 막기 위한 장치입니다. `DEBUG`는 `false`(기본값)로 둡니다. `true`면 JWT 시크릿이 재시작마다 바뀌어 세션이 풀리고 `/api/docs`가 노출됩니다.
>
> `ENCRYPT_KEY`는 나중에 바꾸면 저장된 refresh 토큰과 Personal Access Token이 전부 무효가 되어, 전원이 다시 로그인하고 토큰을 재발급해야 합니다.
>
> `ALLOWED_ORIGINS`에는 사람들이 브라우저로 여는 공개 주소를 `https://<도메인>` 형식으로 적습니다(경로·끝 슬래시 없이, 여러 개면 쉼표). 이 값은 CORS 허용 목록이면서 **비밀번호 재설정 메일 링크의 주소**입니다. 운영 compose는 `FRONTEND_URL`을 넘기지 않으므로, 관리자가 접속한 주소가 목록에 있으면 그 항목, 없으면 첫 항목으로 링크를 만듭니다. 비어 있으면 링크가 `http://localhost:3000/auth/reset?…`, 예제 값이 남아 있으면 `https://weave.example.com/…`이 되어, 메일은 정상 발송돼도 버튼이 Weave로 가지 않습니다. `make prod-deploy`는 빌드 전에 이 값을 검사해 비었거나 localhost·예제 도메인·잘못된 형식이면 `RESET LINK CHECK FAIL`과 고칠 설정을 출력하고 아무것도 바꾸지 않은 채 멈춥니다. 형식만 보는 검사이므로 그 도메인이 실제 이 서버의 주소인지는 직접 확인하세요. 값을 바꾼 뒤에는 `make prod-deploy`로 적용합니다(`make prod`도 백엔드 컨테이너를 새 값으로 다시 만들지만 이 검사를 거치지 않습니다).

### 3. 스택 시작

```bash
make prod-deploy                             # 재설정 링크 주소 검사 → 빌드 → 일회용 DB로 백엔드 시작 확인 → 배포
make prod-ps                                 # nginx, backend, frontend, db 네 개가 Up 인지
curl -sI http://127.0.0.1:13000 | head -1    # HTTP/1.1 200 (또는 3xx) 이면 정상
```

첫 설치와 업데이트 모두 같은 명령을 씁니다. `make prod-deploy`에 빌드가 포함되어 있으므로 `make prod-build`를 먼저 실행할 필요가 없습니다. DB 마이그레이션은 backend 컨테이너가 뜰 때 `alembic upgrade head`로 자동 실행됩니다.

### 4. 서버 nginx + HTTPS

서버에 nginx와 certbot을 설치하고, 13000으로 넘기는 HTTP 서버 블록을 먼저 만듭니다. WebSocket 헤더가 없으면 채팅과 문서 동시 편집이 되지 않으니 블록을 그대로 쓰세요.

```bash
sudo apt install -y nginx certbot python3-certbot-nginx

sudo tee /etc/nginx/sites-available/weave >/dev/null <<'EOF'
server {
    listen 80;
    server_name weave.example.com;            # ← 실제 도메인
    client_max_body_size 20M;

    location / {
        proxy_pass http://127.0.0.1:13000;    # ← .env.production 의 EXPOSE_PORT
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # WebSocket (채팅, 문서 동시 편집)
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
    }
}
EOF

sudo ln -s /etc/nginx/sites-available/weave /etc/nginx/sites-enabled/weave
sudo nginx -t && sudo systemctl reload nginx

# 인증서 발급 — 443 블록과 http→https 리다이렉트를 certbot이 이 파일에 추가한다
sudo certbot --nginx -d weave.example.com
```

갱신은 certbot이 설치한 systemd 타이머가 자동으로 합니다(`sudo certbot renew --dry-run`으로 확인). 완성된 설정의 모양과 추가 보안 헤더(HSTS 등)는 [nginx/host-nginx.conf.example](nginx/host-nginx.conf.example)을 참고하세요.

### 5. 확인

브라우저에서 `https://weave.example.com`을 열어 설정 마법사가 뜨면 성공입니다. 워크스페이스와 첫 관리자 계정을 만드세요.

```bash
make prod-logs      # 문제가 있으면 여기부터
```

### 6. (선택) 푸시 알림

브라우저를 닫아도 오는 Web Push에는 VAPID 키가 필요합니다. 없어도 앱 안 알림은 동작합니다.

```bash
make prod-generate-vapid       # VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY 출력
```

출력된 두 값과 `VAPID_SUBJECT=mailto:admin@your-domain.com`을 `.env.production`에 넣고 컨테이너를 다시 만듭니다. 런타임 값이라 이미지를 다시 빌드할 필요는 없습니다:

```bash
make prod
```

### 7. (선택) GitHub App 연동

PR과 태스크를 연결하려면 README의 [GitHub App 연동](README.ko.md#github-app-연동) 절차대로 GitHub App을 만들고, `GITHUB_APP_ID` / `GITHUB_APP_PRIVATE_KEY` / `GITHUB_WEBHOOK_SECRET`을 `.env.production`에 넣은 뒤 `make prod`. 웹훅 URL은 `https://weave.example.com/api/github/webhook`입니다.

## 업데이트

**최초 도입 시** 이미 열려 있는 탭에는 업데이트 감지 기능이 없습니다. 배포 후 한 번은 작업을 저장하고 각 탭과 설치 앱 창을 다시 열어 주세요. 이후에는 평소처럼 `make prod-deploy`를 실행합니다. 빌드 번호는 자동으로 생성됩니다. 교체 전 검사에서 프론트엔드의 `/version.json`과 백엔드의 `/api/health`가 같은 스크럼 형식을 가리키는지 확인합니다.

로그인한 탭은 화면이 보이는 동안 60초마다, 탭에 돌아오거나 연결이 복구될 때 새 빌드를 확인합니다. 지원 화면은 입력과 저장을 확인한 뒤 같은 주소를 다시 엽니다. 작성 중인 댓글이나 메시지는 직접 등록하거나 취소하세요. 수동 전환 안내가 나오면 저장 후 새로고침하세요.

**스크럼**은 서버에 입력이 전달된 뒤에도 주간 보드와 회고의 마지막 편집이 DB에 저장됐는지 확인한 후 자동으로 다시 엽니다. 확인할 수 없으면 창을 유지하고 연결이 복구된 뒤 다시 시도하세요. 형식이 달라지면 이전 탭의 공동편집이 중단됩니다. 저장 확인이 끝나지 않았다면 필요한 내용을 먼저 복사한 뒤 안내에 따라 다시 열고 누락된 부분만 붙여 넣으세요. 서버 메모리에만 남은 편집은 강제 종료 시 복구되지 않을 수 있습니다.

**메신저**는 새 버전에서 같은 초안을 수정 없이 다시 보내면 기존 전송 번호를 재사용합니다. 내용을 바꾸거나 창을 새로 열면 새 메시지로 처리하므로 먼저 대화 내역을 확인하세요. 이전 탭에는 중복 방지와 스크럼 DB 저장 대기가 소급 적용되지 않습니다. 새 탭이 구 서버에 연결되면 지원 여부를 확인할 때까지 전송을 보류합니다.

**DB 변경 066**은 기존 메시지와 방을 유지하며 재시도 식별용 컬럼과 인덱스를 추가합니다. 배포 전 DB를 백업하고 인덱스 생성 중 쓰기 지연을 고려하세요. 이 변경을 적용한 뒤에는 이전 백엔드 이미지로만 되돌리지 마세요. 066 이력을 유지한 수정 이미지를 권장합니다. 부득이하게 065로 내릴 때는 쓰기를 멈추고 백업 후 066을 포함한 이미지에서 `alembic downgrade 065`를 실행한 다음 이전 이미지를 시작합니다. 재시도 식별 정보가 삭제되므로 미확인 메시지는 대화 내역을 확인하고 다시 보내세요.

**개발자**는 신·구 편집기가 같은 문서를 안전하게 읽고 다시 저장할 수 없는 변경에만 `frontend/library/scrumSchema.json`의 `scrumSchemaVersion`과 `backend/library/scrum_cells.py`의 `SCRUM_SCHEMA_VERSION`을 함께 올립니다. 번호 변경으로 기존 데이터가 변환되지는 않습니다. 새 형식의 문서가 저장됐다면 이전 이미지로 바로 되돌리지 말고 먼저 데이터 호환성과 복구 방법을 확인하세요.

> **프론트엔드 커밋 `f9779623`부터 스크럼 이슈 칩을 지원합니다.** 이 변경이 없는 구버전에서 같은 칸의 읽기 전용 요약만 열어도 새 이슈 칩이 모두의 화면과 저장본에서 사라질 수 있습니다. 구버전에서 업데이트하기 전에는 스크럼 사용자 전원에게 전송 미확인 안내가 사라질 때까지 기다린 뒤 모든 기기의 스크럼 탭과 설치 앱(PWA) 창을 닫도록 안내하세요.
>
> 업데이트 후에는 모두 새 버전으로 다시 연 뒤에만 `/i`를 사용하거나 이슈 URL·칩을 붙여넣으세요. 두 브라우저에서 같은 스크럼 칸을 열고 한쪽에서 넣은 이슈 칩이 양쪽에 보이고 다시 열어도 남는지 확인하세요.

```bash
cd /opt/weave
git pull --ff-only
make prod-deploy    # 재설정 링크 주소 검사 → 이미지 빌드 → 일회용 DB로 백엔드 시작 확인 → 통과하면 그 이미지로 교체
make prod-ps
```

`make prod-deploy`는 먼저 재설정 링크 주소 설정(2단계의 `ALLOWED_ORIGINS`)을 검사한 뒤, 실행 중인 컨테이너를 그대로 둔 채 이미지를 빌드합니다. 운영 compose의 실행 명령·entrypoint·healthcheck를 사용하되, **임시 시크릿과 비어 있는 일회용 Postgres**로 백엔드를 띄워 마이그레이션·시작·DB 응답을 확인합니다. 빌드는 성공해도 필수 패키지 누락으로 서버가 시작하지 못하는 문제를 교체 전에 잡는 절차입니다.

빌드나 시작 확인이 실패하면 서비스를 교체하지 않고, 빌드가 옮긴 이미지 태그도 되돌립니다. 되돌리기 자체가 실패하면 `RESTORE FAILED`와 수동 복구 명령을 출력합니다. 통과하면 다시 빌드하지 않고 검증한 이미지로 교체하고, 실제 백엔드 이미지 ID가 일치하는지 확인합니다. 기존 백엔드 이미지가 있고 새 이미지와 다르면 `weave-backend:previous`로 보관합니다.

이 검사는 프론트엔드 실행, 실제 운영 시크릿·외부 연동, 기존 데이터에 대한 마이그레이션까지 검증하지는 않습니다. 업데이트 전에는 포함된 마이그레이션을 확인하고 필요한 DB 백업을 준비하세요. 운영 429 오류를 조사할 예정이라면 컨테이너 교체 전에 로그도 보관하세요. 교체 뒤에는 로그인과 실제 화면 동작을 확인합니다.

## 운영 설정과 배포 뒤 확인

- **백엔드 워커 1개**: 협업 방과 실시간 알림 연결은 프로세스 메모리에 있습니다. `--workers 1`을 유지하고, 워커를 늘리려면 먼저 프로세스 간 상태 공유를 설계하세요. 비밀번호의 bcrypt 계산은 별도 스레드에서 실행해 서버의 요청 처리를 붙잡지 않도록 합니다.
- **WebSocket 메시지 상한 2 MiB**: 운영·개발 모두 `--ws-max-size 2097152`입니다. 이를 넘는 메시지는 연결 종료 코드 `1009`로 거절됩니다. 채팅도 UTF-8 바이트 수로 계산합니다.
- **백엔드 패키지 고정**: 개발·운영 Dockerfile은 [backend/constraints.txt](backend/constraints.txt)를 사용합니다. 의존성이나 보안 패치를 갱신할 때는 목록을 수정하고 새 이미지로 테스트·시작 확인을 다시 실행하세요.
- **프론트 Node 버전 고정**: [frontend/Dockerfile](frontend/Dockerfile)·[frontend/Dockerfile.prod](frontend/Dockerfile.prod)·[.nvmrc](.nvmrc)가 같은 정확한 Node 버전을 씁니다. `make prod-verify`(`make prod-deploy`도 같음)는 빌드마다 프론트 베이스만 새로 받아 같은 태그의 Alpine 갱신은 반영하지만 새 Node 패치는 반영하지 않습니다. Node 패치가 나오면 `FROM node:` 줄 전부와 `.nvmrc`를 새 버전으로 함께 바꾸고 테스트와 `make prod-verify`를 다시 실행하세요.

`make prod-ps`에서 backend·db가 healthy인지 확인한 뒤, 두 브라우저에서 스크럼 입력이 서로 보이는지와 캔버스의 저장 중·저장 결과 표시를 확인하세요. 연결 안내와 이탈 경고의 범위는 README의 [협업 편집](README.ko.md#협업-편집)에 있습니다.

서버의 저장소 루트에서 실행 명령에 `--workers 1`, `--ws-max-size 2097152`가 있는지, 고정 목록과 설치 목록의 해시가 같은지도 확인할 수 있습니다:

```bash
docker exec weave-backend cat /proc/1/cmdline | tr '\0' ' '
grep -v '^#' backend/constraints.txt | LC_ALL=C sort | sha256sum
docker exec weave-backend pip freeze --exclude weave-backend | LC_ALL=C sort | sha256sum
```

## 자주 쓰는 명령

| 명령어 | 설명 |
|--------|------|
| `make prod-deploy` | 첫 설치·업데이트 권장 — 재설정 링크 주소 검사, 빌드, 일회용 DB로 백엔드 시작 확인, 통과한 이미지로 교체 |
| `make prod-verify` | 빌드와 백엔드 시작 확인만 — 실행 중인 서비스는 그대로 (실패하면 이미지 태그도 되돌림) |
| `make prod-build` | 바로 빌드하고 시작 — 시작 확인과 이전 이미지 보관 절차를 건너뜀 |
| `make prod` | 현재 이미지 태그로 시작·재생성 — 빌드·시작 확인·주소 검사 없음; 런타임 설정 변경 반영에 사용 |
| `make prod-down` | 중지 (데이터 볼륨은 유지) |
| `make prod-logs` | 로그 |
| `make prod-ps` | 서비스 상태 |
| `make prod-generate-vapid` | VAPID 키 생성 (푸시 알림용) |

> 개발용 명령(`make up`, `make restart`, `make logs` …)은 `docker-compose.yml`을 보므로 운영 서버에서는 쓰지 않습니다.

## 보안 참고사항

- **필수 시크릿**: `JWT_SECRET_KEY`, `ENCRYPT_KEY`, DB 비밀번호. 비어 있거나 플레이스홀더면 백엔드가 시작되지 않습니다.
- **Swagger UI**(`/api/docs`): `DEBUG=false`에서는 꺼집니다.
- **요청 제한**: 로그인·회원가입·비밀번호 재설정 같은 인증 경로와 AI 채팅·집계 엔드포인트에 기본 적용됩니다.
- **보안 헤더**: `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`는 컨테이너 nginx가, Content-Security-Policy는 Next.js 미들웨어가 요청마다 nonce와 함께 붙입니다. HSTS는 서버 nginx에서 추가하세요(예제 파일 참고).
- **CORS**: `ALLOWED_ORIGINS`에 적은 origin만 허용합니다. 쉼표로 여러 개 지정할 수 있습니다. 같은 값이 비밀번호 재설정 메일 링크의 주소로도 쓰입니다(2단계).
- **신뢰 프록시**: 컨테이너 nginx는 도커 브리지 대역(`set_real_ip_from 172.16.0.0/12`, [nginx/default.conf](nginx/default.conf))에서 온 연결 — 즉 서버 nginx — 의 `X-Forwarded-For`로 실제 클라이언트 IP를 복원하고, 백엔드는 같은 대역(`TRUSTED_PROXIES`)의 nginx가 전달한 IP만 믿습니다. 그래서 서버 nginx 뒤에서도 실제 클라이언트 IP를 기준으로 로그인 요청 제한과 로그가 동작합니다. 사무실처럼 공인 IP를 공유하면 요청 한도도 공유하므로, 로그인 거절(429)이 생기면 IP·요청 경로별 로그를 먼저 확인하세요. 13000이 기본으로 `127.0.0.1`에만 열리기 때문에 이 신뢰를 외부에서 악용할 수 없습니다 — `EXPOSE_BIND`를 넓히면 방화벽으로 13000을 막고, 프록시 대역이 172.16/12가 아니면 두 곳을 함께 바꾸세요.

## 문제 해결

| 증상 | 확인할 것 |
|---|---|
| 배포 직후 backend가 재시작을 반복 | `make prod-logs` — `RuntimeError: JWT_SECRET_KEY must be set` 같은 시크릿·플레이스홀더 메시지 |
| `curl 127.0.0.1:13000`은 되는데 도메인으로는 안 열림 | `sudo nginx -t`, DNS A 레코드, 방화벽 80/443 |
| 페이지는 뜨는데 채팅·문서 동시 편집이 안 됨 | 서버 nginx 블록의 `Upgrade` / `Connection "upgrade"` 헤더(4단계) |
| 로그인이 자꾸 풀림 | `DEBUG=true`로 떠 있지 않은지 (`make prod-logs`의 시작 경고) |
| `make prod-deploy`가 `RESET LINK CHECK FAIL`로 멈춤 | 이미지와 운영 컨테이너는 그대로입니다. 출력된 설정(`ALLOWED_ORIGINS`, 직접 추가했다면 `FRONTEND_URL`)을 `.env.production`에서 공개 https 주소로 고친 뒤 다시 실행합니다. 같은 이름의 셸 환경변수가 있으면 그 값이 우선합니다 |
| 재설정 메일의 버튼이 localhost나 example 주소로 열림 | `ALLOWED_ORIGINS`(2단계). 고친 뒤 `make prod-deploy`로 적용하고, 이미 보낸 링크는 바뀌지 않으므로 재설정 링크를 다시 발급합니다 |
| `make prod-deploy`가 `SMOKE FAIL`·`VERIFY FAIL`로 멈춤 | 운영 서비스와 이미지 태그는 그대로입니다(빌드가 옮긴 태그를 실행 중 이미지로 되돌림). 출력된 백엔드 로그(예: `ImportError`)를 보고 고친 뒤 다시 실행 |
| `RESTORE FAILED`가 나옴 | 이미지 태그가 검증되지 않은 빌드를 가리킬 수 있습니다. `make prod`를 실행하지 말고, 출력된 `docker tag …` 명령으로 되돌린 뒤 `docker image inspect -f '{{.Id}}' weave-backend`가 `docker inspect -f '{{.Image}}' weave-backend`와 같은지 확인 |
| 교체 뒤 문제가 생김 | `weave-backend:previous`가 원하는 복구 버전인지 확인한 뒤 `docker tag weave-backend:previous weave-backend && make prod` — 다시 빌드하지 않고 백엔드 이미지를 되돌립니다 (새 DB 마이그레이션이 없었던 배포만) |

`:previous`는 백엔드 이미지가 달라질 때만 갱신되므로, 같은 이미지로 다시 배포했다면 한 번보다 더 이전 배포를 가리킬 수 있습니다. `:pre-verify`는 다음 검증 때 덮어쓰는 임시 보관 태그입니다. 위 이미지 이름은 Compose 프로젝트 이름이 `weave`일 때의 예시이며, 다른 이름을 쓰면 `docker compose --env-file .env.production -f docker-compose.prod.yml config --images`로 실제 태그를 확인하세요.
