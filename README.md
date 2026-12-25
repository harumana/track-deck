# TRACK DECK v2.5.0 (트랙덱)

구글 드라이브에 모아 둔 **오디오 드라마**를 이어 듣고, 좋아하는 대사를 구간으로 저장하고, A↔B로 무한 반복하는 개인 보관함 PWA.
구 **DRAMA BOX**가 이름과 주소를 바꿔 **TRACK DECK**(저장소 `harumana/track-deck`)으로 옮겨 왔어요.

- 앱: <https://harumana.github.io/track-deck/>
- 설치: 아이폰 사파리에서 열고 **공유 → 홈 화면에 추가** (전체 화면 앱으로 실행돼요)
- `01. 드씨`를 바로 붙이는 링크: `https://harumana.github.io/track-deck/?add=1P8jq23zjB5MFowoIGvVTeuDaoeZ99Mif&name=01.%20%EB%93%9C%EC%94%A8`
- 여러 드라이브의 드씨 폴더를 **바로가기로 모아 둔** `TRACK DECK - 드씨 통합` 링크: `https://harumana.github.io/track-deck/?add=128FKp5XSVADS3XIPA6O_EhNuvPV9FSpK&name=TRACK%20DECK%20-%20%EB%93%9C%EC%94%A8%20%ED%86%B5%ED%95%A9`

## v2.5.0에서 달라진 것 — 성우별 보기 + Google 로그인 계정 재사용

- **`성우` 탭 (성우별 보기)** — 파일 태그를 하나도 건드리지 않고 작품별 공식 성우진·제작사를 보여 줘요
  - `data/cast.json`: `TRACK DECK - 드씨 통합`의 53작품 **주연 성우진 · 제작사 · 원작 작가** (+ 확인 근거·특이사항 `note`)
  - 작품 이름은 NFC·대소문자·공백·특수문자를 걷어 낸 키로 유연하게 연결(`PASSION (패션)` ↔ `passion-패션`)
  - 성우 목록은 **출연 편수 많은 순**(손수호 9편 → 정주원·김명준·김민주·박성영·강호철·강성우 7편 → 장성호 6편 …) + **성우 검색** + 이름을 누르면 그 성우의 작품 카드 목록 → 작품 상세로 이동
  - 작품 상세·목록에 **제작사 배지**(`아코`·`야해` …)와 **성우 칩**을 표시하고, 성우 칩을 누르면 그 성우 모아 보기로 이동
  - 작품 상세의 **`+ 성우`** — 직접 추가한 성우 태그는 `dramabox.v1`의 `customCast`(이 기기에만)에 저장되고, 백업 JSON에도 함께 담겨요
  - 스낵보이스처럼 폴더 자체가 성우 이름인 소스는 작품 이름이 성우 이름과 정확히 같으면 그 성우 페이지에 함께 묶어요(`류승곤`, `손수호` …)
  - 하단 탭바는 5개(보관함 · 성우 · 북마크 · 재생목록 · 설정) 그대로 고정, 새 아이콘은 단색 선 SVG 마이크
- **Google 로그인 계정 재사용** — 폴더를 여러 개 추가해도 로그인 팝업 0번
  - 드라이브 연결 시트에 이미 유효한 토큰이 있는 계정이 있으면 기본 버튼이 **`연결된 계정으로 바로 추가 (<email>)`**로 바뀌고, 팝업 없이 기존 `email`·`token`·`expiresAt`을 그대로 재사용해 폴더만 추가·스캔해요
  - 작은 보조 버튼 **`다른 구글 계정으로 연결`**은 `prompt: 'select_account'`로 새 계정을 골라 붙여요(여러 구글 계정 혼용)
  - 폴더가 비어 있을 때 토스트에 **`다른 계정 권한일 수 있어요`** 힌트를 함께 보여 줘요 (`스낵보이스`는 `hrmnt8687@gmail.com`에만 권한 있음)
- **커버플로우 방향 교정** — 양옆 카드의 `rotateY`를 오른쪽 `+`, 왼쪽 `−`로 뒤집어 **가장자리로 갈수록 뒤로 멀어지는 부채꼴**로 펼쳐요(v2.4.1의 오목한 방향을 교정)
- `sw.js` `2.5.0` — 캐시 이름 `track-deck-v2.5.0`, `data/cast.json` 프리캐시 포함, 정적 자산 쿼리 `?v=2.5.0`
- 저장 데이터(`localStorage` `dramabox.v1`, IndexedDB `drama-box`·`playCache`·`coverCache`)는 그대로예요 — `customCast` 키만 새로 더해져요

## v2.4.1에서 달라진 것 — 커버플로우 7장 표시

- 커버플로우 간격을 좁혀 **가운데 1장 + 좌우 3장씩 = 7장**이 한눈에 겹쳐 보여요
  - 가로 위치는 스테이지 폭에 비례: 모바일 354px 기준 `51 / 90 / 125px`, 데스크톱 524px 기준 `76 / 133 / 184px`
  - 멀어질수록 회전각 `0° → 22° → 30° → 36°`, 크기 `1 → .88 → .80 → .72`, 불투명도 `1 → .94 → .86`
  - 좌우 3장까지 `near`(불러오기·터치 가능), 4장 이상은 숨김 — 스와이프/방향키·`1 / N` 알약·탭 억제는 그대로
- `sw.js` `2.4.1` — 캐시 이름 `track-deck-v2.4.1`, 정적 자산 쿼리 `?v=2.4.1`

## v2.4에서 달라진 것 — Google Drive 바로가기(Shortcut) 폴더·파일 지원

- 하나의 폴더(예: `TRACK DECK - 드씨 통합`) 안에 다른 드라이브의 드씨 폴더를 **Google Drive 바로가기**(`application/vnd.google-apps.shortcut`)로 모아 두면, 그 바로가기들을 **작품 폴더로 인식**해요
  - 목록 요청에 `shortcutDetails(targetId,targetMimeType)`를 함께 받아(`fields`), `targetMimeType`이 폴더인 바로가기(`resolveFolderId`)를 작품·하위 폴더로 취급
  - **표시 이름은 바로가기 자신의 이름**을 쓰고, **작품 ID·`folderId`는 실제 대상 폴더의 `targetId`**를 씁니다 — 같은 작품이 여러 경로(중복 링크)로 겹쳐도 작품 하나로 합쳐져요
  - 하위 폴더를 **재귀 탐색**해 2단 이상 중첩된 폴더도 트랙을 모으고, 그룹 이름은 `1부 / 1부 심화`처럼 경로로 표시
  - **순환 바로가기(A→B→A, 자기 자신) 방지**: 폴더 ID 기준 `visited` 집합으로 이미 훑은 폴더는 다시 파고들지 않아요 (폴더당 목록 조회 1회)
  - 같은 파일이 두 경로에서 두 번 나와도 `seenFiles`(파일 ID)로 중복 트랙을 만들지 않아요
  - **오디오·이미지 파일 바로가기**는 `targetId`를 실제 파일 ID로 써서 재생·ID3 커버 추출·표지 로딩이 원본 파일로 그대로 동작해요 (`resolveFileId`, 바로가기는 `targetMimeType`으로 오디오/이미지 판별)
  - 모든 Drive 요청에 `supportsAllDrives=true`, 목록에 `includeItemsFromAllDrives=true` (공유 드라이브 안의 바로가기 대상 탐색)
  - `?add=폴더ID&name=이름` 링크도 그대로 — 통합 폴더 ID 하나면 전 드라이브의 드씨가 한 화면에
- 앨범아트 숨김 설정 문구에서 부적절한 표현을 뺐어요 — `앨범아트를 숨겼어요` / `앨범아트 숨김(표지 감추기)` (기능은 그대로)
- `sw.js` `2.4.0` — 캐시 이름 `track-deck-v2.4.0`, 정적 자산 쿼리 `?v=2.4.0`
- 저장 데이터(`localStorage` `dramabox.v1`, IndexedDB `drama-box`·`playCache`·`coverCache`)와 v2.3.1 아이콘은 그대로예요

## v2.3.1에서 달라진 것 — 새 앱 아이콘(라벤더 그레이 + 화이트)

- 앱 아이콘을 **라벤더 그레이 바탕 + 화이트 헤드폰·겹친 덱 카드·뮤트 퍼플 파형**(`downloads/track_deck/combo3_lavender.png`, 1024×1024)으로 전면 교체했어요
- `icons/` 전부 재생성: `icon-1024`·`icon-512`·`icon-256`·`icon-192`·`icon-180`·`apple-touch-icon`(180, 알파 없는 풀블리드 RGB)·`favicon-32`·`icon.svg`(512 PNG 내장)
- `icons/icon-maskable-512.png` 신설 — 안드로이드 maskable 용, 심볼을 86%로 줄여 라벤더 그레이(`#D8D4E5`, 원본 가장자리 실측색)로 패딩
- 상단 좌상단 브랜드 마크·온보딩 상단 큰 마크도 인라인 `wave` 아이콘에서 새 `icons/icon-192.png`로 교체
- `manifest.webmanifest` 아이콘 `src`·`index.html` 자산에 `?v=2.3.1`, `sw.js` `2.3.1` — 캐시 이름 `track-deck-v2.3.1`
- 저장 데이터(`localStorage` `dramabox.v1`, IndexedDB `drama-box`·`playCache`·`coverCache`)는 그대로예요

## v2.3에서 달라진 것 — MP3 내장 앨범 커버 자동 추출

- **MP3 안에 박힌 앨범 아트를 자동으로 꺼내요**: 작품 폴더에 별도 표지 파일(`.jpg`/`.png`)이 없으면 첫 트랙 MP3의 **ID3v2 `APIC`(v2.2 `PIC`) 앨범 아트**를 읽어 표지로 써요.
  - 순서: ① 폴더의 별도 표지(coverId/coverThumb) → ② 없으면 첫 트랙의 내장 커버
  - `Range: bytes=0-131071`(128KB)로 ID3v2 헤더의 `tagSize`를 먼저 보고, 태그가 더 크면 태그 끝(최대 4MB)까지만 추가 요청 — 50~150MB 파일 전체를 받지 않아요
  - ID3v2.2(`PIC`) · v2.3(`APIC`, big-endian 크기) · v2.4(`APIC`, synchsafe 크기) 파서를 순수 JS(`js/id3.js`)로 구현, `image/png`·`image/jpeg`를 구분
  - 결과는 **IndexedDB `coverCache`**에 영구 캐시(다음 방문엔 네트워크 0회). APIC가 없는 작품은 `none`도 캐시해 매번 재요청하지 않아요
  - 커버가 꺼내지면 보관함(커버플로우·목록·표지벽)·작품 상세·플레이어 큰 아트·미니 플레이어·잠금화면(MediaSession)까지 자동 반영
  - 커버 요청(별도 이미지·APIC)은 동시에 최대 3개, 화면에 보이는 카드·줄부터 먼저 불러와요
  - 기존 IndexedDB(`drama-box`)는 버전 1 → 2로 올라가며 `playCache`는 그대로 유지돼요
- **커버플로우 인디케이터**: 작품이 10개를 넘으면 점이 화면 끝까지 늘어서지 않고 **`1 / 30` 알약 숫자**로 표시해요 (10개 이하는 기존 점 유지)
- **하단 탭바 여백**: `scroll-padding-bottom`·하단 안전 여백을 보강해 인앱 브라우저의 하단 툴바가 있어도 `모든 작품` 제목과 목록이 도크에 가리지 않게 했어요
- `sw.js` `2.3.0` — 캐시 이름 `track-deck-v2.3.0`, 정적 자산 쿼리 `?v=2.3.0`

## v2.2에서 달라진 것 — TRACK DECK 리브랜딩

- 이름·메타데이터를 **TRACK DECK**으로: `<title>`, 상단 로고, 빈 화면 안내, `manifest.webmanifest`(`name`·`short_name`), 설정의 앱 정보, 잠금화면 MediaSession 표지, README
- 주소를 **`https://harumana.github.io/track-deck/`**로 옮겼어요 (저장소 `harumana/drama-box` → `harumana/track-deck`)
- **기존 기록은 그대로 남아요**: `localStorage` 키(`dramabox.v1`·`dramabox.v1.sample`)와 IndexedDB 이름(`drama-box`)은 이전 이름 때의 값을 그대로 씁니다 — 북마크·구간·재생 위치·드라이브 연결·오프라인 재생 캐시가 새 주소에서도 100% 유지돼요
- **이전 백업도 불러올 수 있어요**: 새 백업 파일은 `"app": "TRACK DECK"`으로 내보내고, `"app": "DRAMA BOX"` 백업도 그대로 받아들여요 (파일 이름은 `trackdeck-backup-YYYYMMDD.json`)
- **Google OAuth는 그대로**: `harumana.github.io` 오리진이 같아서 승인된 JavaScript 원본을 바꿀 필요가 없어요
- `sw.js` `2.2.0` — 캐시 이름 `track-deck-v2.2.0`, 활성화할 때 이전 `drama-box-*`·지난 `track-deck-*` 캐시를 정리해요 (같은 오리진의 다른 앱 캐시는 건드리지 않음)
- 정적 자산 쿼리 `?v=2.2.0`으로 올려 이전 캐시를 자동으로 갈아치워요

## v2.1에서 고친 것

- **커버플로우 스와이프**: 이제 표지(.flow-card) 위에서 직접 터치·드래그해도 좌우 카드가 넘어가요. 스와이프 직후 작품이 잘못 열리지 않게 click을 막고, 짧은 탭(이동 10px 미만)은 예전처럼 옆 카드 회전·가운데 카드 상세 열기로 동작합니다. `touch-action: pan-y` 보강.
- **앨범 커버 로딩**: OAuth 드라이브도 서비스 워커 없이 표지를 그립니다.
  - 작품 스캔 때 `thumbnailLink`의 고해상도 버전(`=s600`)을 `coverThumb`로 저장
  - ① `coverThumb`을 먼저 표시 → 실패하면 ② `Authorization: Bearer`로 `alt=media` 원본을 직접 fetch 해 **Blob URL**로 표시(메모리 캐시, SW 미등록·토큰 미전달 상태에서도 동작)
  - 토큰이 갱신·재연결되면 이전에 실패했던 커버를 자동으로 다시 불러오고, 실패한 `<img>`를 지우지 않고 `.cover-broken`으로 내려 재시도할 수 있게 했습니다
  - 401 응답 시 `tokenFor(force)`가 실제로 토큰을 갱신하지 못하던 버그를 고쳤습니다
- 표지 이미지가 없거나 불러오는 중일 때는 카드·타일·작품 헤더에 작품 제목이 들어간 타이포 표지를 보여 줍니다
- `sw.js` `2.1.0` — 토큰 갱신 실패 시 캐시 토큰 정리·재요청 보강

## v2.0에서 달라진 것

UI/UX를 바닥부터 다시 설계했습니다 — **Apple Liquid Glass · 아이폰 기본 앱 감성 · 클린 여백**, 모든 아이콘은 단색 선 SVG(컬러 이모지 없음).

- **하단 고정 탭 4개**: `보관함` · `북마크` · `재생목록` · `설정` (얕은 1뎁스)
- **미니 플레이어**: 탭바 바로 위에 떠 있는 반투명 유리 알약. 탭하면 풀스크린 바텀시트 플레이어가 올라와요.
- **보관함**: 3D 커버플로우 캐러셀(양옆 표지가 중앙을 향해 오목하게 마주 봄) ↔ 표지벽(격자) 전환 토글
- **빠른 검색 (cmdk 스타일, `⌘K` / `Ctrl+K` / `/` / 돋보기)**: 작품 · 트랙 · 대사 메모를 즉시 검색, ↑↓·Enter·Esc
- **바텀시트 플레이어 (Vaul 스타일)**: 핸들을 위로 끌면 확장, 아래로 끌면 닫기(모바일·데스크톱 포인터 드래그)
- **Sonner 스타일 스택형 토스트**

## 무엇을 할 수 있나요

### 보관함
- 상단 `최근 들은 작품` 커버플로우 — 옆 표지를 탭하거나 스와이프해 돌려 보기, `이어 듣기` / `트랙 보기`
- `모든 작품` 목록 · 격자(표지벽) 전환, 여러 드라이브를 연결했을 때 드라이브별 필터 칩
- 작품 폴더 안의 파트(`1부`, `2부` …)와 오디오 파일을 자연 정렬로 표시, 폴더의 표지 이미지를 자동으로 사용
- **샘플 미리보기**: 드라이브를 연결하기 전에도 샘플 작품 6개 · 구간 5개로 앱을 둘러볼 수 있어요(실제 기록과 분리된 저장소)
- 드라이브가 없을 때: 온보딩 → `01. 드씨 연결` · `샘플로 체험하기` · `다른 폴더 · 공개 폴더 연결`

### 바텀시트 플레이어
- 큰 앨범아트(ON/OFF), 22px 감각의 터치 슬라이더, `10/15/30/60초` 앞뒤 이동(설정에서 변경)
- **배속 0.75x ~ 2.0x**, **수면 타이머**(15/30/60분 · 트랙 끝 · 해제), 반복(끔/전체/한 곡)
- **A-B 구간 반복**: `A` · `B`를 잡으면 바로 A↔B 반복, `해제`로 풀기. 트랙 바에 구간이 표시돼요
- **`구간 저장` 원탭 버튼**: A-B를 잡아 두었으면 그 구간을, 아니면 현재 지점을 바로 저장(토스트의 `메모 달기`로 대사·메모 추가)
- **플레이어를 열면 바로 아래에 해당 트랙의 구간 즐겨찾기 목록** — 한 번 눌러 점프·A↔B 반복
- 잠금화면 **MediaSession** 메타데이터·커버(표지가 없으면 이름 기반 커버를 만들어 표시)·재생 위치 연동
- **선택한 트랙만 재생** — 목록에서 트랙을 누르면 그 트랙 하나만 대기열이 돼요. 작품 전체를 담고 싶을 때만 `+` 버튼으로 담습니다

### 북마크 · 메모 (NIJI VOICE v214 A안)
- 작품별 접이식 묶음
- **1줄 헤더 + 우상단 타임스탬프 + `나만 보기` 배지**, 왼쪽 **2.5px 선 대사 인용**, 굵은 본문 메모
- 탭하면 그 구간을 바로 재생(A↔B면 반복), 연필로 대사·메모 수정, 휴지통으로 삭제

### 재생목록
- 지금 재생 카드, 대기열(트랙 빼기 · 비우기), 최근 들은 작품(이어 듣기 · 기록 지우기)

### 오프라인 & 캐시
- **재생 자동 캐시(playCache, IndexedDB)**: 한 번 들은 트랙을 이 기기에 저장해 다음부터는 드라이브를 타지 않아요. 저장 공간이 모자랄 때만 오래된 것부터 정리
- **재생 위치 자동 기억** — 트랙을 닫아도 멈춘 지점에서 이어 듣기
- 설정에서 캐시 사용량 확인 · 비우기

### 설정
- **드라이브**: 여러 구글 계정 동시 연결(계정마다 토큰·이메일 따로), 로그인 없이 **공개 폴더 + Google API 키**, 새로고침·다시 연결·이름 변경·해제
- 재생: 건너뛰기 간격, 앨범아트 숨김(표지 감추기)
- 화면: 테마 `자동(기기 설정) / 라이트 / 다크`
- 백업·복원, 외부 링크로 열기, 앱 링크 복사, 저장 공간 초기화

### 멀티 드라이브 · 보안 (v1.0.3 그대로)
- 링크로 한 번에 추가: `?add=폴더ID&name=이름` (API 키 모드면 `&key=API키`)
- **공유 드라이브(Shared Drive)** 지원 — 모든 Drive 요청에 `supportsAllDrives=true`, 목록에는 `includeItemsFromAllDrives=true`
- **Google Drive 바로가기(Shortcut)** 폴더·파일 자동 인식 (v2.4 — `README`의 v2.4 절 참고)
- 백업 JSON에서 **`apiKey` · `token` · `expiresAt` 제외**, 가져오기 **스키마 검증** · **`__proto__` 오염 차단**
- **`safeUrl()` / `safeImgUrl()` + CSP**: `javascript:`·`data:text/html`·`data:image/svg+xml` 같은 주소는 화면에 넣지 않아요
- 서비스워커 `sw.js` 버전(`2.1.0`)을 올려 구버전 캐시를 자동 교체

## 개인정보

- 폴더 ID, API 키, 구글 액세스 토큰, 북마크와 재생 기록은 **이 기기의 localStorage에만** 저장됩니다. 서버가 없습니다.
- 구글 드라이브는 **읽기 전용**(`drive.readonly`) 권한만 요청합니다.
- 저장소에는 어떤 폴더 ID·키도 들어 있지 않습니다. 백업 JSON에도 토큰·API 키는 담기지 않습니다.
- 오프라인 캐시(IndexedDB `playCache`)와 추출한 내장 커버(`coverCache`)도 이 기기에만 있습니다.
- 재생은 Service Worker가 `/_drive/<source>/<file>` 요청에 토큰을 붙여 Range를 그대로 중계합니다. 이 방식이 막히면 파일을 내려받아 재생하는 폴백이 동작합니다.

## 구조

```
index.html            화면 껍데기 · 선 아이콘 SVG 스프라이트 · CSP · 바텀시트 플레이어
css/app.css           Liquid Glass 디자인 토큰(라이트/다크) · 레이아웃
js/app.js             탭·커버플로우·작품 상세·플레이어 UI·빠른 검색·드라이브 연결·백업
js/player.js          재생 엔진(대기열·배속·A-B·수면 타이머·MediaSession·위치 저장)
js/drive.js           Google Drive(다중 계정 토큰·공개 폴더 키·SW 스트림 프록시)
js/store.js           localStorage 저장소(스키마 검증·__proto__ 차단·백업 export/import)
js/cache.js           IndexedDB playCache(재생 자동 캐시) · coverCache(MP3 내장 커버 영구 캐시)
js/id3.js             ID3v2.2/2.3/2.4 APIC·PIC 앨범 아트 파서(순수 JS)
js/sample.js          샘플 미리보기 데이터(작품 6 · 구간 5 · 즉석 WAV)
js/ui.js              safeUrl/safeImgUrl · Sonner 스타일 토스트 · 시트
js/theme-boot.js      첫 페인트 전 테마 적용
sw.js                 껍데기 캐시 + 드라이브 스트리밍 프록시
tools/qa_v2.py        Playwright QA(모바일 라이트/다크 · 데스크톱 · 보안 · 인터랙션 60항목)
tools/qa_v21.py       Playwright QA(커버플로우 스와이프 · OAuth 표지 로딩)
tools/qa_v23.py       Playwright QA(MP3 내장 APIC 커버 추출 · Range · IndexedDB 캐시 · 1/30 인디케이터 · 하단 여백)
tools/qa_v24.py       Playwright QA(Google Drive 바로가기 폴더·파일 · 순환 차단 · 중복 병합 · ?add= 통합 링크)
tools/test_id3.mjs    ID3v2 APIC 파서 단위 테스트(node tools/test_id3.mjs)
tools/jscheck.py      JS 괄호·리터럴 검사(노드 없는 환경용)
tools/check_drive_params.py  supportsAllDrives 파라미터 검사
```

## 검증

```bash
python3 tools/jscheck.py
python3 tools/check_drive_params.py
node tools/test_id3.mjs         # ID3v2 APIC 파서 단위 테스트
python3 tools/qa_v2.py          # 모바일 라이트/다크 · 데스크톱
python3 tools/qa_v21.py         # 커버플로우 스와이프 · OAuth 표지
python3 tools/qa_v23.py         # 내장 APIC 커버 · Range · 캐시 · 인디케이터 · 하단 여백
python3 tools/qa_v24.py         # 바로가기 폴더·파일 · 순환 차단 · 중복 병합 · 통합 링크
```

## 직접 호스팅하기

```bash
git clone https://github.com/harumana/track-deck.git
cd track-deck
python3 -m http.server 8765
# http://localhost:8765
```

정적 파일만으로 동작합니다(GitHub Pages, Netlify, Cloudflare Pages 등).
구글 로그인을 쓰려면 [Google Cloud Console](https://console.cloud.google.com/)에서 OAuth 클라이언트(웹)를 만들고
승인된 JavaScript 원본에 배포 도메인을 추가한 뒤, `js/drive.js`의 `DEFAULT_CLIENT_ID`를 바꿔 주세요.
공개 폴더 모드는 Drive API가 사용 설정된 프로젝트의 API 키만 있으면 됩니다.
