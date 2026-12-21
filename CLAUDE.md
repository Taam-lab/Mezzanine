# Mezz Watch (메자닌 모니터링)

Next.js 14 + Prisma(Supabase Postgres) 웹앱은 Vercel, `worker/`(Python)는 Render 에 배포된다.

## 배포

- 운영 브랜치는 `claude/adoring-pascal-FQ4ID` (저장소 기본 브랜치). 여기에 머지되면 Vercel 이
  운영 배포한다. 다른 브랜치에 푸시하면 프리뷰 배포만 생긴다.
- DB 마이그레이션은 자동 적용되지 않는다. 사용자가 `prisma/migrations/*/migration.sql` 을
  Supabase SQL Editor 에 직접 붙여넣는다. 그래서 SQL 은 `IF NOT EXISTS` 등으로 여러 번
  실행해도 안전하게 쓴다.

## 작업을 마치면 (사용자 지시)

묻지 말고 PR 생성부터 머지까지 바로 한다.

1. `npx tsc --noEmit -p .` 와 `next build` 가 통과하는지 확인한다
   (빌드에는 `DATABASE_URL` 에 아무 Postgres URL 이나 넣으면 된다).
2. 작업 브랜치를 푸시하고 `claude/adoring-pascal-FQ4ID` 로 PR 을 만든다.
3. PR 의 Vercel 프리뷰 상태(commit status "Vercel")가 success 인지 확인한다.
4. squash 머지한다. 커밋 제목 끝에 `(#PR번호)`.

예외: 새 마이그레이션 SQL 이 있는 변경은 머지 전에 사용자가 Supabase 에 SQL 을 넣었는지
먼저 확인받는다. 코드가 먼저 배포되면 없는 테이블·컬럼을 읽다가 화면이 깨진다.

## 코벤펀드 명세부

`/venture-funds` 는 운용사마다 양식이 다른 신탁재산명세부(.xlsx/.xls)를 브라우저에서 읽는다.
파서는 `src/lib/ventureFundParse.ts` 이고, 지원하는 양식과 규칙은 파일 상단 주석에 있다.
새 양식이 "양식을 알아보지 못했습니다"로 실패하면 그 파일을 받아 헤더 이름 후보를 늘리고,
지금까지 받은 명세부가 모두 같은 합계로 읽히는지 다시 확인한다.

## DART 공시 원문

운영(Vercel)에서는 dart.fss.or.kr 웹사이트(뷰어·검색)가 막힌다 — 응답이 없거나 끊긴다.
서버에서 공시를 읽을 때는 opendart.fss.or.kr 공식 API 를 쓴다. 원문은 공시서류원본파일
(`document.xml`, `src/lib/dartDocument.ts`)이고, 웹사이트는 시간 예산(`WebBudget`) 안에서만
보조로 시도한다. 기다리다 함수 제한시간을 넘기면 화면에는 JSON 대신 타임아웃 응답이 간다.
샌드박스에서는 웹사이트가 열리니, 운영과 같은지 보려면 웹사이트 요청을 막고 시험한다.

## 풋옵션 회차표

조기상환청구권 회차별 청구기간(`putOptionSchedule`, 대시보드의 "현재 행사 가능" 알림이 쓴다)은
`src/lib/putScheduleTables.ts` 가 본문 텍스트에서 표 단위로 읽는다. 표 머리글로 풋/콜 표를
가르고, 청구기간 두 칸은 날짜로 고른다. 고친 뒤에는 `npm test` 를 돌리고, 새로 틀린 양식은
그 공시의 표 앞뒤를 잘라 `putScheduleTables.test.mts` 에 추가한다.

## 리스크 체크리스트 (관리종목 요건)

종목 상세의 체크리스트는 기초자산 회사(EB 는 교환대상 회사)가 관리종목 지정 요건에 해당하는지
본다. 기준표와 판정은 `src/lib/delistingRules.ts`(순수 함수, 시점별 기준은 날짜로 고르는 표),
데이터 수집은 `src/lib/riskData.ts`, 실행·저장은 `src/lib/riskCheck.ts`
(`POST /api/positions/[id]/risk-check`)다. 판정은 CRITICAL = 요건 충족, WARNING = 근접.

- 상세를 열 때마다 돈다. 시세(네이버)와 거래소 공시 목록(OpenDART list.json)은 매번 받는다.
- 재무·감사의견은 `_FIN` 행에 스냅샷으로 두고, 근거 공시(최신 사업·반기·분기보고서,
  잠정실적·손익구조 30% 변동·감사보고서 제출)의 접수번호가 바뀌었을 때만 다시 받는다.
  백그라운드 작업은 없다.
- 보유종목 목록의 RISK 열(위험 n / 주의 n)은 저장된 결과를 GROUP BY 한 번으로 읽는다
  (`riskSummaryQuery`). 목록을 열 때는 점검하지 않는다. 7일 넘은 결과는 흐리게 보인다.
  "리스크 점검" 버튼은 브라우저가 종목별 API 를 3개씩 나눠 부른다 (서버 한 번에 돌리면
  함수 제한시간 60초를 넘는다).
- 거래소 공시는 원본파일(document.xml)이 없고 운영에서 DART 웹사이트가 막혀서, 본문(벌점,
  실적 수치)은 네이버 공시 본문으로 읽는다.
- 규정이 바뀌면 표(`MARKET_CAP_TABLE`, `revenueThreshold` 등)에 시행일과 함께 줄을 더하고
  `npm test` 를 돌린다.

## 서버의 외부 요청은 `cache: "no-store"`

Next 14 는 GET 만 있는 라우트(대시보드 피드 등)에서 옵션 없는 `fetch` 응답을 데이터 캐시에
기한 없이 넣는다. Google News 가 이렇게 처음 받은 내용에 굳어 대시보드 뉴스가 새로 들어오지 않았다.
외부 API·웹페이지를 부르는 `fetch` 에는 `cache: "no-store"` 를 붙인다 (자체 캐시는 메모리 Map 으로).
