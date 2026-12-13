<p align="center">
  <img src="docs/demo.svg" width="100%" alt="RightTree — fix/cart에서 righttree pick 3000 3001을 실행하면 3001이 출력돼. 3000은 main에서 띄운 서버야.">
</p>

<p align="center">
  <a href="README.md"><strong>English</strong></a> &nbsp;·&nbsp;
  <a href="#바로-실행하기">시작하기</a> &nbsp;·&nbsp;
  <a href="#playwright">Playwright</a> &nbsp;·&nbsp;
  <a href="#결과-읽기">결과 읽기</a>
</p>

장바구니 테스트가 통과했어. 그런데 테스트가 접속한 `3000`번 포트엔 아까 `main`에서 띄운 서버가 그대로 떠 있어. 방금 고친 `fix/cart`의 서버는 `3001`번에 떴고, 둘 다 `200 OK`를 돌려줘.

**RightTree**는 서버가 어느 Git 작업 트리에서 실행 중인지 확인해. `check`로 테스트를 시작하기 전에 포트를 확인하거나, `pick`으로 현재 작업 트리에 맞는 포트를 고를 수 있어.

## 바로 실행하기

```sh
git clone https://github.com/cherryberryhong/righttree.git
cd righttree
npm run demo
```

데모는 임시 Git 폴더 두 곳에 서버를 하나씩 띄워. 둘 다 `ready`라고 응답하지만 `check`는 첫 번째 서버를 거르고, `pick`은 두 번째 서버의 포트 번호를 출력해. 실제 포트 번호는 예시와 다를 수 있어. 데모가 끝나면 서버를 끄고 임시 폴더를 지워.

**실행 환경** · macOS 또는 Linux, Node.js 20 이상, Git 2.28 이상, `lsof`. 데모는 설치나 빌드 없이 실행할 수 있어.

<details>
<summary>macOS에서 Homebrew로 Node를 설치했거나 Alpine을 쓴다면</summary>

macOS 27.2에서 Homebrew로 설치한 Node를 쓰면 `netstat`이 빈 소켓 목록을 돌려줄 때가 있어. 이 문제로 매번 종료 코드 2가 나온다면 [nodejs.org](https://nodejs.org/)에서 받은 Node로 실행해 봐.

Alpine에 기본으로 들어 있는 BusyBox `lsof`는 필요한 항목을 출력하지 않아. `lsof` 패키지를 따로 설치해 줘.

</details>

## 테스트 전에 포트 확인하기

**테스트할 앱 폴더**에서 실행해. `/path/to/righttree`는 위에서 복제한 RightTree 폴더의 절대 경로로 바꿔 줘.

```sh
npm install -D /path/to/righttree
./node_modules/.bin/righttree check 3000 && npx playwright test
```

앱에 설치한 버전을 쓰려면 `./node_modules/.bin/righttree`로 실행해. `npx righttree`만 입력하면 이름이 같은 다른 패키지를 내려받을 수 있어.

<details>
<summary><code>npx --no-install</code>을 써도 주의할 점</summary>

`npx --no-install righttree check 3000`은 새로 내려받지 않아. 그래도 앱에 설치된 버전이 없으면 상위 폴더의 `node_modules/.bin`, npm 전역 폴더, npx 캐시에 있는 같은 이름의 명령을 실행할 수 있어.

</details>

npm 스크립트에서는 `"pretest": "righttree check 3000"`처럼 이름만 써도 돼. 앱에 설치하지 않고 바로 실행할 수도 있어.

```sh
node /path/to/righttree/bin/righttree.js check 3000
```

서버가 뜨는 중이라면 `--wait`를 붙여 줘. 포트가 비어 있는 동안만 다시 확인하고 결과가 나오면 바로 끝나.

```sh
./node_modules/.bin/righttree check 3000 --wait 30 && npx playwright test
```

### 포트가 바뀌었을 때

`pick`에 후보 포트를 넘기면 현재 작업 트리에 맞는 포트 번호만 출력해.

```sh
./node_modules/.bin/righttree pick 3000 3001 5173
```

후보는 최대 8개야. 빈 포트는 건너뛰고, 둘 이상이 일치하거나 확인할 수 없는 프로세스가 있으면 멈춰. 같은 작업 트리에서 실행한 앱끼리는 구별할 수 없어.

`pick`에도 `--wait`와 `--json`을 쓸 수 있어. `pick --wait`는 일치하는 포트도, 확인할 수 없는 리스너도 없고 후보 중 아직 빈 포트가 하나라도 있는 동안만 기다려.

## Playwright

[기존 서버 재사용](https://playwright.dev/docs/test-webserver)이 켜져 있으면 Playwright가 서버 시작 명령을 건너뛸 수 있어. 최상위 `webServer`를 쓰는 프로젝트라면 서버 준비가 끝난 뒤 실행되는 `globalSetup`에서 확인해.

```js
// check-server.mjs
import { assertWorktree } from 'righttree';

export default function setup({ rootDir }) {
  assertWorktree(3000, { cwd: rootDir });
}
```

설정 파일에 `globalSetup: './check-server.mjs'`를 추가하고 직접 실행 중인 서버 포트를 넣어. [실행 예제](examples/playwright/)는 브라우저 설치 없이 HTTP 요청만으로 잘못된 서버가 재사용되는 상황을 재현해.

## 결과 읽기

| 종료 코드 | 뜻 |
| --- | --- |
| `0` | 작업 트리 일치 |
| `1` | 다른 작업 트리. `pick`에서는 모든 후보가 불일치 |
| `2` | 서버 없음, 확인 불가, 중복 일치 또는 도구 오류. `pick`이나 `--json`의 결과를 출력하지 못한 경우도 포함 |
| `64` | 잘못된 명령이나 옵션. 명령 없이 `righttree`만 실행한 경우도 포함 |

`-C 폴더`로 기준 폴더를 바꾸고, `--wait 초`(최대 600)로 서버가 뜰 때까지 기다리고, `--json`으로 진단 정보를 받아. `check -q`는 결과를 출력하지 않아.

### JavaScript

라이브러리의 동기 함수 `checkPort(3000)`은 결과 객체를 반환해. 그 `status`는 `match`(일치), `mismatch`(다른 작업 트리), `missing`(리스너 없음), `unknown`(확인 불가) 중 하나야.

`assertWorktree(3000)`은 일치하지 않으면 예외를 던져. 두 함수 모두 인자나 검사 도구에 문제가 있으면 예외를 던져.

`cwd`에는 경로나 `file:` 스킴의 `URL` 객체를 넣을 수 있어. 옵션은 `cwd` 하나뿐이고 다른 이름을 넣으면 `TypeError`가 나. `cwd`를 잘못 적었을 때 조용히 현재 폴더로 검사하는 일을 막으려는 거야. 같은 이유로 옵션은 `{ cwd }`처럼 평범한 객체여야 해. `{ cwd }` 대신 `URL` 객체를 그대로 넣어도 `TypeError`가 나.

포트가 여러 개면 `checkPorts([3000, 3001])`을 써. 포트마다 결과를 하나씩 돌려주고 기준 트리는 Git에 한 번만 물어봐.

예외의 `code`가 `RIGHTTREE_BUSY`라면 일시적인 실패야. 검사 도중 리스너가 바뀌었거나 `lsof`가 제시간에 끝나지 않은 경우라서 다시 시도하면 될 수 있어. 모두 동기 함수라서 요청 처리 중에는 피하고 앱이 시작할 때 써.

<details>
<summary><strong>JSON 출력 예시와 리스너별 진단 정보</strong></summary>

```json
{
  "port": 3000,
  "status": "unknown",
  "expected": { "root": "/work/shop-cart", "branch": "fix/cart" },
  "listeners": [
    { "pid": 4242, "command": "node", "addresses": ["::1"], "cwd": "/work/shop-cart/web",
      "worktree": { "root": "/work/shop-cart", "branch": "fix/cart" }, "reason": null },
    { "pid": null, "command": null, "addresses": ["127.0.0.1"], "cwd": null,
      "worktree": null, "reason": "hidden" }
  ]
}
```

실제 출력은 한 줄이야. `addresses`에는 `127.0.0.1`, `::1`, 또는 전체 인터페이스를 뜻하는 `*`가 들어가. 작업 트리가 확인된 리스너는 `reason`이 `null`이고, 아니면 이유가 들어가.

| `reason` | 뜻 |
| --- | --- |
| `hidden` | 소켓은 열려 있는데 주인이 내가 볼 수 없는 프로세스야. `pid`는 `null` |
| `cwd-hidden` | 프로세스는 보이지만 작업 폴더가 보이지 않아 |
| `cwd-unresolved` | `lsof`가 알려 준 폴더를 디스크에서 확인하지 못했어 |
| `not-git` | 그 폴더가 Git 작업 트리 안이 아니야 |
| `git-failed` | Git이 그 저장소를 읽지 못했어 |

`command`는 시스템이 알려 주는 이름 그대로야. macOS에서는 `node`이고, Linux에서는 메인 스레드 이름이라서 최근 Node.js에서는 `MainThread`로 나와.

`righttree pick --json`은 `{"status": ..., "selected": ..., "results": [...]}` 형태로 출력해. `results`에는 포트마다 위와 같은 객체가 하나씩 들어가고, `selected`는 고른 포트 번호 또는 `null`이야. 둘 이상이 일치하면 `status`가 `ambiguous`가 돼.

경로나 이름에 든 제어 문자와 방향 표시 문자는 `\u` 이스케이프로 출력돼. 그대로 화면에 찍어도 안전하고, 파싱하면 원래 값이 나와. 오류는 `{"status":"error","message":"..."}` 형태야.

</details>

## 확인할 수 있는 범위

현재 폴더와 포트를 열고 있는 각 프로세스의 작업 폴더가 같은 Git 작업 트리에 속하는지 확인해. 브랜치명이 같아도 복제한 폴더가 다르면 다른 트리로 봐.

<details>
<summary>작업 트리와 리스너를 확인하는 과정</summary>

Git이 "작업 트리 안"이라고 답하고, 실제로 그 루트 아래에 있고, 그 폴더와 루트에서 Git이 같은 저장소를 찾을 때만 인정해. 그래서 `core.worktree` 설정으로 다른 트리를 가리키기만 하는 폴더나 트리 안에 들어 있는 별도 저장소는 통과하지 못해. `lsof`로 IPv4·IPv6 로컬 및 전체 인터페이스 리스너를 함께 확인하고, 검사 도중 리스너 목록이 달라지면 멈춰.

커널의 소켓 목록(macOS는 `/usr/sbin/netstat`, Linux는 `/proc/net/tcp`)도 함께 대조해. `sudo`로 띄운 서버, 다른 계정의 서버, 컨테이너 런타임이 연 포트처럼 `lsof`에 주인이 보이지 않는 소켓이 있으면 "숨은 리스너"로 표시하고 결과는 확인 불가(`unknown`)가 돼. 서버 없음이나 통과로 처리하지 않아.

</details>

같은 작업 트리 안의 다른 앱, 빌드의 최신 여부, HTTP 응답이나 클라이언트의 연결 가능 여부까지는 판별할 수 없어. 검사 직후 서버가 바뀔 수도 있어. 접근 권한을 결정하는 용도로 쓰지 마.

<details>
<summary>프록시, 컨테이너, 서브모듈과 숨은 리스너 관련 제약</summary>

- IPv6로만 열린 소켓도 일치로 나올 수 있어. 클라이언트가 IPv4로만 접속한다면 따로 확인해야 해.
- 리스닝 소켓을 실제로 쥐고 있는 프로세스와 그 프로세스의 현재 폴더를 봐. 프로세스 매니저, 클러스터의 주 프로세스, 프록시, 터널은 다른 프로그램 대신 소켓을 쥐고 있어. `node ../other/server.js`처럼 다른 폴더에서 경로로 띄운 서버는 띄운 위치의 폴더로 보여. `npm --prefix DIR run dev`는 먼저 `DIR`로 이동하니까 `DIR`이 비교 대상이 돼.
- 루트는 경로로 비교해. Linux의 바인드 마운트처럼 같은 트리를 다른 마운트 위치로 열면 다른 트리로 봐.
- 서브모듈은 별개의 작업 트리야. 서브모듈 안에서 띄운 서버는 바깥 프로젝트와 일치하지 않고, 반대도 마찬가지야. 복제본 안에 또 복제본이 있을 때도 같아. 프로젝트 자체는 저장소가 아닌데 상위 폴더가 저장소라면 그 상위 저장소가 비교 기준이 돼.
- 숨은 리스너는 로컬 주소별 소켓 개수를 세어서 찾아. 소켓을 쥔 프로세스를 세는 게 아니야. 그래서 내가 볼 수 없는 프로세스가 보이는 프로세스와 같은 리스닝 소켓을 함께 쥐고 있으면 소켓 수가 늘지 않아서 알아채지 못해. 서버에 소켓을 넘겨주고도 계속 쥐고 있는 서비스 관리자가 그런 예야. Linux에서는 RightTree가 실행된 네트워크 네임스페이스만 세.
- 최근 macOS(27.2에서 확인)는 Homebrew로 설치한 Node처럼 임시(ad-hoc) 서명된 프로그램이나 그런 프로그램이 실행한 프로그램에는 `netstat` 소켓 목록을 비워서 돌려줘. 그러면 숨은 리스너가 없다고 확인할 수 없으니까 모든 검사가 종료 코드 2로 끝나고 이유를 알려 줘. nodejs.org에서 받은 Node는 괜찮아.

</details>

### 진단 정보와 개인정보

CLI와 라이브러리는 로컬의 `git`과 `lsof`를 실행하고 로컬 소켓 목록을 읽을 뿐, HTTP 요청을 보내거나 서버를 종료하지 않아. 데모와 테스트는 임시 서버를 사용해.

로그를 공유할 때는 **브랜치명, 경로, 명령 이름, PID를 가려 줘.** JSON이나 이름이 겹치는 결과에는 절대 경로가 포함돼.

<details>
<summary>Git과 lsof를 찾는 경로와 환경 변수</summary>

`git`과 `lsof`는 `PATH`의 절대 경로에서만 찾고 `node_modules/.bin`은 어떻게 적혀 있든, 심볼릭 링크로 가리키든 건너뛰어. npm, pnpm, Yarn 1이 의존성 명령을 두는 곳이 거기라서 그래. Yarn 2 이상은 이름이 다른 임시 폴더에 두는데, 그 폴더는 다른 폴더와 똑같이 찾아봐. 그래서 직접 의존성이 `git`이나 `lsof`라는 이름의 명령을 내놓으면 그게 대신 실행돼. 두 도구는 `PATH` 등 꼭 필요한 환경 변수만 남긴 상태로 실행해. macOS에서는 `PATH`에 실행할 수 있는 `lsof`가 없으면 `/usr/sbin/lsof`를 써. Git에는 `safe.directory` 같은 내 설정이 적용되도록 `HOME`과 `XDG_CONFIG_HOME`을, `sudo`로 실행했을 때는 `SUDO_UID`를 추가로 넘겨.

</details>

## 개발

`npm test`로 테스트를 실행해. 지원 환경과 테스트 방법은 [기여 가이드](CONTRIBUTING.md)에서 확인할 수 있어. 라이선스는 [MIT](LICENSE)야.
