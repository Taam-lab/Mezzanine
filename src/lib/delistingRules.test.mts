// 관리종목 요건 판정 시험. 실행: npm test
// 공시 문구는 실제 거래소 공시(DART) 제목·본문에서 가져왔다.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addDays,
  consecutiveBelow,
  evalAuditOpinion,
  evalCapitalImpairment,
  evalDesignation,
  evalDisclosurePenalty,
  evalMarketCap,
  evalMinPrice,
  evalPeriodicReports,
  evalPretaxLoss,
  evalRehabilitation,
  evalRevenue,
  evalReview,
  evalVolume,
  parsePenalty1y,
  parseResultDisclosure,
  withDisclosed,
  parsePeriodicTitle,
  revenueThreshold,
  type DailyBar,
  type FinancialSnapshot,
  type FinYear,
  type FinInterim,
  type KrxFiling,
  type MarketData,
} from "./delistingRules.ts";

const EOK = 1e8;
const KOSDAQ = { market: "KOSDAQ" as const, today: "2026-12-18" };
const KOSPI = { market: "KOSPI" as const, today: "2026-12-18" };

function year(y: number, o: Partial<FinYear> = {}): FinYear {
  return {
    year: y,
    revenueSeparate: 100 * EOK,
    revenueConsolidated: null,
    pretax: 5 * EOK,
    operating: 5 * EOK,
    equity: 100 * EOK,
    equityTotal: 100 * EOK,
    capital: 50 * EOK,
    ...o,
  };
}

function interim(periodEnd: string, months: number, o: Partial<FinInterim> = {}): FinInterim {
  return {
    kind: months === 6 ? "half" : "quarter",
    periodEnd,
    months,
    fiscalYear: Number(periodEnd.slice(0, 4)),
    reportName: `${months === 6 ? "반기" : "분기"}보고서 (${periodEnd.replace("-", ".")})`,
    rcpNo: "20261114000001",
    ...year(Number(periodEnd.slice(0, 4))),
    ...o,
  };
}

function snap(o: Partial<FinancialSnapshot> = {}): FinancialSnapshot {
  return {
    fetchedAt: "2026-12-01T00:00:00Z",
    corpCode: "00000001",
    consolidated: false,
    annual: {
      reportName: "사업보고서 (2025.12)",
      rcpNo: "20260320000001",
      periodEnd: "2025-12",
      years: [year(2025), year(2024), year(2023)],
    },
    half: null,
    latestInterim: null,
    auditAnnual: null,
    auditHalf: null,
    shares: null,
    errors: [],
    ...o,
  };
}

/** start 부터 평일만 n 개 */
function bars(start: string, n: number, close: (i: number) => number, volume = 100_000): DailyBar[] {
  const out: DailyBar[] = [];
  let d = start;
  while (out.length < n) {
    const wd = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (wd !== 0 && wd !== 6) out.push({ date: d, close: close(out.length), volume });
    d = addDays(d, 1);
  }
  return out;
}

/** today 로 끝나는 평일 n 개 */
function barsEndingAt(today: string, n: number, close: (i: number) => number, volume = 100_000): DailyBar[] {
  let d = today;
  const dates: string[] = [];
  while (dates.length < n) {
    const wd = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (wd !== 0 && wd !== 6) dates.unshift(d);
    d = addDays(d, -1);
  }
  return dates.map((date, i) => ({ date, close: close(i), volume }));
}

function market(b: DailyBar[], shares: number): MarketData {
  const last = b[b.length - 1];
  return { bars: b, listedShares: shares, marketCap: last.close * shares, asOf: last.date };
}

test("불성실공시 본문의 최근 1년 벌점", () => {
  // 다보링크 2026.12.04 불성실공시법인지정(공시번복)
  assert.equal(
    parsePenalty1y(
      "지정일 2026-12-07 부과벌점 3.0 공시위반제재금(원) - 공시책임자 등 교체요구 여부 미해당 - 교체요구 대상 - - 교체사유 - 2. 최근 1년간 불성실공시법인 부과벌점(당해 부과벌점 포함) 3.0 3. 근거규정 코스닥시장 공시규정 제28조",
    ),
    3,
  );
  // 케이씨티 2026.12.10 — 벌점을 제재금으로 대체해 0.0
  assert.equal(
    parsePenalty1y("2. 최근 1년간 불성실공시법인 부과벌점(당해 부과벌점 포함) 0.0 3. 근거규정 코스닥시장 공시규정 제27조"),
    0,
  );
  assert.equal(parsePenalty1y("벌점 내용 없음"), null);
});

test("정기보고서 제목", () => {
  assert.deepEqual(parsePeriodicTitle("분기보고서 (2026.09)"), { kind: "quarter", periodEnd: "2026-09" });
  assert.deepEqual(parsePeriodicTitle("[기재정정]사업보고서 (2025.12)"), { kind: "annual", periodEnd: "2025-12" });
  assert.equal(parsePeriodicTitle("주요사항보고서(유상증자결정)"), null);
});

test("매출액 기준 단계 상향", () => {
  assert.equal(revenueThreshold("KOSDAQ", 2025), 30);
  assert.equal(revenueThreshold("KOSDAQ", 2026), 50);
  assert.equal(revenueThreshold("KOSDAQ", 2029), 100);
  assert.equal(revenueThreshold("KOSPI", 2027), 200);
});

test("자본잠식: 코스닥은 가장 최근 정식 시점(반기말)으로 판정", () => {
  // 2025 사업연도말 60% 잠식, 2026 반기말 회복
  const s = snap({
    annual: {
      reportName: "사업보고서 (2025.12)",
      rcpNo: "1",
      periodEnd: "2025-12",
      years: [year(2025, { equity: 20 * EOK, capital: 50 * EOK }), year(2024)],
    },
    half: interim("2026-06", 6, { equity: 60 * EOK, capital: 50 * EOK }),
  });
  const r = evalCapitalImpairment(s, KOSDAQ);
  assert.equal(r.status, "WARNING"); // 사업연도말은 충족했지만 이후 해소
  const r2 = evalCapitalImpairment(snap({ half: interim("2026-06", 6, { equity: 20 * EOK, capital: 50 * EOK }) }), KOSDAQ);
  assert.equal(r2.status, "CRITICAL");
  assert.match(r2.summary, /반기말 자본잠식률 60%/);
  // 코스피는 반기말만으로는 충족 아님
  assert.equal(evalCapitalImpairment(snap({ half: interim("2026-06", 6, { equity: 20 * EOK, capital: 50 * EOK }) }), KOSPI).status, "WARNING");
  // 자기자본 10억 미만 (코스닥)
  const r3 = evalCapitalImpairment(snap({ annual: { reportName: "x", rcpNo: "1", periodEnd: "2025-12", years: [year(2025, { equity: 8 * EOK, capital: 5 * EOK })] } }), KOSDAQ);
  assert.equal(r3.status, "CRITICAL");
  // 반기말 완전자본잠식 → 실질심사
  const r4 = evalCapitalImpairment(snap({ half: interim("2026-06", 6, { equity: -1 * EOK, equityTotal: -1 * EOK }) }), KOSPI);
  assert.equal(r4.status, "CRITICAL");
});

test("매출액: 미달·근접·올해 추세·시총 면제", () => {
  const at = (rev: number, o: Partial<FinancialSnapshot> = {}) =>
    snap({ annual: { reportName: "사업보고서 (2025.12)", rcpNo: "1", periodEnd: "2025-12", years: [year(2025, { revenueSeparate: rev * EOK })] }, ...o });
  assert.equal(evalRevenue(at(25), KOSDAQ, 300 * EOK).status, "CRITICAL");
  assert.equal(evalRevenue(at(40), KOSDAQ, 300 * EOK).status, "WARNING"); // 45억 미만, 올해 기준 50억에도 못 미침
  assert.equal(evalRevenue(at(120), KOSDAQ, 300 * EOK).status, "NORMAL");
  // 3분기 누적 30억 → 연환산 40억 < 2026 기준 50억
  const r = evalRevenue(at(120, { latestInterim: interim("2026-09", 9, { revenueSeparate: 30 * EOK }) }), KOSDAQ, 300 * EOK);
  assert.equal(r.status, "WARNING");
  assert.ok(r.details!.some((d) => /연환산 40억/.test(d)));
  // 지주회사 가능성: 별도 미달, 연결 충족 → 주의
  const hold = snap({ annual: { reportName: "x", rcpNo: "1", periodEnd: "2025-12", years: [year(2025, { revenueSeparate: 10 * EOK, revenueConsolidated: 500 * EOK })] } });
  assert.equal(evalRevenue(hold, KOSDAQ, 300 * EOK).status, "WARNING");
  // 2026 사업연도부터 시총 600억 이상 면제
  const s26 = snap({ annual: { reportName: "사업보고서 (2026.12)", rcpNo: "1", periodEnd: "2026-12", years: [year(2026, { revenueSeparate: 20 * EOK })] } });
  assert.equal(evalRevenue(s26, { market: "KOSDAQ", today: "2027-04-01" }, 700 * EOK).status, "NORMAL");
  assert.equal(evalRevenue(s26, { market: "KOSDAQ", today: "2027-04-01" }, 100 * EOK).status, "CRITICAL");
});

test("법차손: 3년 중 2회면 충족, 코스피는 해당 없음", () => {
  const loss = (y: number, l: number, eq: number) => year(y, { pretax: -l * EOK, equity: eq * EOK, equityTotal: eq * EOK });
  const two = snap({ annual: { reportName: "x", rcpNo: "1", periodEnd: "2025-12", years: [loss(2025, 60, 100), year(2024), loss(2023, 30, 50)] } });
  assert.equal(evalPretaxLoss(two, KOSDAQ).status, "CRITICAL");
  const one = snap({ annual: { reportName: "x", rcpNo: "1", periodEnd: "2025-12", years: [loss(2025, 60, 100), year(2024), year(2023)] } });
  assert.equal(evalPretaxLoss(one, KOSDAQ).status, "WARNING");
  // 10억 미만 손실은 비율이 커도 해당 없음
  const small = snap({ annual: { reportName: "x", rcpNo: "1", periodEnd: "2025-12", years: [loss(2025, 8, 10), loss(2024, 8, 10), year(2023)] } });
  assert.equal(evalPretaxLoss(small, KOSDAQ).status, "NORMAL");
  assert.equal(evalPretaxLoss(two, KOSPI).status, "NA");
});

test("감사의견", () => {
  const a = (op: string, emphasis: string | null = null) => ({ opinion: op, emphasis, auditor: "한영", reportName: "사업보고서 (2025.12)", rcpNo: "1" });
  assert.equal(evalAuditOpinion(snap({ auditAnnual: a("적정") })).status, "NORMAL");
  assert.equal(evalAuditOpinion(snap({ auditAnnual: a("한정") })).status, "CRITICAL");
  assert.equal(evalAuditOpinion(snap({ auditAnnual: a("의견거절") })).status, "CRITICAL");
  assert.equal(evalAuditOpinion(snap({ auditAnnual: a("적정", "계속기업 존속능력에 대한 중요한 불확실성") })).status, "WARNING");
  const half = { opinion: "부적정", reportName: "반기보고서 (2026.06)", rcpNo: "2" };
  assert.equal(evalAuditOpinion(snap({ auditAnnual: a("적정"), auditHalf: half })).status, "CRITICAL");
  assert.equal(evalAuditOpinion(null).status, "UNKNOWN");
});

test("연속 미달 거래일", () => {
  const b = bars("2026-11-02", 10, (i) => (i < 4 ? 2000 : 900));
  assert.deepEqual(consecutiveBelow(b, (x) => x.close, () => 1000), { days: 6, since: b[4].date });
  // 기준 시행 전 날짜에서 멈춘다
  const c = bars("2026-06-22", 10, () => 500);
  assert.equal(consecutiveBelow(c, (x) => x.close, (d) => (d >= "2026-07-01" ? 1000 : null)).days, 3); // 7/1~7/3
});

test("시가총액: 30거래일 연속 미달이면 충족, 2027년부터 이익 면제", () => {
  const shares = 10_000_000;
  // 1,800원 × 1천만주 = 180억 < 200억, 35거래일
  const low = market(barsEndingAt("2026-12-18", 35, () => 1800), shares);
  assert.equal(evalMarketCap(low, null, KOSDAQ).status, "CRITICAL");
  // 같은 시총이라도 코스피(300억) — 당연히 충족
  assert.equal(evalMarketCap(low, null, KOSPI).status, "CRITICAL");
  // 10거래일만 미달
  const recent = market(barsEndingAt("2026-12-18", 35, (i) => (i < 25 ? 5000 : 1800)), shares);
  const r = evalMarketCap(recent, null, KOSDAQ);
  assert.equal(r.status, "WARNING");
  assert.match(r.summary, /10거래일 연속 미달/);
  // 400억 — 주의 기준(300억) 위
  assert.equal(evalMarketCap(market(barsEndingAt("2026-12-18", 35, () => 4000), shares), null, KOSDAQ).status, "NORMAL");
  // 2027-02 판정, 최근 사업연도 법차손익 15억 → 면제
  const feb = market(barsEndingAt("2027-02-26", 35, () => 1800), shares);
  const profitable = snap({ annual: { reportName: "x", rcpNo: "1", periodEnd: "2025-12", years: [year(2025, { pretax: 15 * EOK })] } });
  assert.equal(evalMarketCap(feb, profitable, { market: "KOSDAQ", today: "2027-02-26" }).status, "NORMAL");
  assert.equal(evalMarketCap(feb, null, { market: "KOSDAQ", today: "2027-02-26" }).status, "CRITICAL");
});

test("동전주: 1,000원 미만 30거래일", () => {
  assert.equal(evalMinPrice(market(barsEndingAt("2026-12-18", 40, () => 950), 1e7), KOSDAQ).status, "CRITICAL");
  assert.equal(evalMinPrice(market(barsEndingAt("2026-12-18", 40, (i) => (i < 35 ? 1100 : 950)), 1e7), KOSDAQ).status, "WARNING");
  assert.equal(evalMinPrice(market(barsEndingAt("2026-12-18", 40, () => 1300), 1e7), KOSDAQ).status, "WARNING");
  assert.equal(evalMinPrice(market(barsEndingAt("2026-12-18", 40, () => 3000), 1e7), KOSDAQ).status, "NORMAL");
});

test("거래량: 코스닥 직전 분기 월평균이 유동주식 1% 미만", () => {
  // 3분기(7~9월) 평일 하루 4,000주 → 월평균 약 8.6만주, 유동주식 1천만주의 1% = 10만주 미달
  const b = bars("2026-06-01", 140, () => 3000, 4000);
  const s = snap({ shares: { issued: 15_000_000, treasury: 1_000_000, majorHolders: 4_000_000, reportName: "분기보고서 (2026.09)" } });
  const r = evalVolume(market(b, 15_000_000), s, KOSDAQ);
  assert.equal(r.status, "CRITICAL");
  assert.match(r.summary, /2026년 3분기 월평균/);
  // 하루 20,000주면 충분
  const ok = evalVolume(market(bars("2026-06-01", 140, () => 3000, 20_000), 15_000_000), s, KOSDAQ);
  assert.equal(ok.status, "NORMAL");
  // 유동주식수를 모르면 충족 대신 주의까지만
  assert.equal(evalVolume(market(b, 15_000_000), null, KOSDAQ).status, "WARNING");
});

const f = (date: string, title: string, o: Partial<KrxFiling> = {}): KrxFiling => ({ date, title, rcpNo: "20261210900001", ...o });

test("불성실공시: 누계벌점 기준", () => {
  const g = (krx: KrxFiling[]) => ({ krx, periodic: [] });
  assert.equal(evalDisclosurePenalty(g([f("2026-12-04", "불성실공시법인지정 (공시번복)", { penalty1y: 3 })]), KOSDAQ).status, "WARNING");
  assert.equal(evalDisclosurePenalty(g([f("2026-12-04", "불성실공시법인지정 (공시불이행 3건)", { penalty1y: 12.5 })]), KOSDAQ).status, "CRITICAL");
  // 벌점을 못 읽으면 주의
  assert.equal(evalDisclosurePenalty(g([f("2026-12-04", "불성실공시법인지정 (공시번복)", { penalty1y: null })]), KOSDAQ).status, "WARNING");
  // 지정예고 뒤 미지정이면 정상
  assert.equal(
    evalDisclosurePenalty(g([f("2026-11-10", "불성실공시법인지정예고 (공시번복)"), f("2026-12-05", "불성실공시법인미지정 (지정유예)")]), KOSDAQ).status,
    "NORMAL",
  );
  assert.equal(evalDisclosurePenalty(g([f("2026-12-09", "불성실공시법인지정예고 (공시불이행)")]), KOSDAQ).status, "WARNING");
  assert.equal(evalDisclosurePenalty(g([]), KOSDAQ).status, "NORMAL");
  assert.equal(evalDisclosurePenalty({ krx: null, periodic: null }, KOSDAQ).status, "UNKNOWN");
});

test("관리종목 지정·해제·우려", () => {
  const g = (krx: KrxFiling[]) => ({ krx, periodic: [] });
  assert.equal(evalDesignation(g([f("2026-08-20", "관리종목지정 (시가총액 미달)")]), KOSDAQ).status, "CRITICAL");
  assert.equal(
    evalDesignation(g([f("2026-08-20", "관리종목지정 (시가총액 미달)"), f("2026-11-02", "관리종목지정해제 (시가총액 미달 해소)")]), KOSDAQ).status,
    "NORMAL",
  );
  assert.equal(evalDesignation(g([f("2026-12-09", "기타시장안내(관리종목지정우려종목) (시가총액 200억원 미달)")]), KOSDAQ).status, "WARNING");
  assert.equal(evalDesignation(g([f("2026-12-10", "기타시장안내 (관리종목 지정사유 추가우려(주가 1,000원 미달))")]), KOSDAQ).status, "WARNING");
  // 우선주만의 안내는 보통주 판정과 무관
  assert.equal(evalDesignation(g([f("2026-12-01", "투자유의안내 (동양1우선주 관리종목지정 우려 예고)")]), KOSPI).status, "NORMAL");
  // 회사가 낸 지정 사유 발생 공시
  assert.equal(evalDesignation(g([f("2026-03-20", "자본잠식50%이상또는매출액50억원미만사실발생")]), KOSPI).status, "CRITICAL");
  assert.equal(evalDesignation(g([f("2026-08-14", "반기또는분기매출액미달사실발생")]), KOSDAQ).status, "WARNING");
});

test("실질심사·매매정지", () => {
  const g = (krx: KrxFiling[]) => ({ krx, periodic: [] });
  assert.equal(evalReview(g([f("2026-12-10", "주권매매거래정지 (상장적격성 실질심사 대상 (사유발생))")]), KOSDAQ).status, "CRITICAL");
  assert.equal(
    evalReview(
      g([
        f("2026-11-01", "주권매매거래정지 (상장적격성 실질심사 대상 (사유발생))"),
        f("2026-12-09", "주권매매거래정지해제 (상장적격성 실질심사 대상 제외 결정)"),
      ]),
      KOSDAQ,
    ).status,
    "WARNING",
  );
  // 병합·분할 같은 기술적 정지는 무시
  assert.equal(evalReview(g([f("2026-12-10", "주권매매거래정지 (주식의 병합, 분할 등 전자등록 변경, 말소)")]), KOSDAQ).status, "NORMAL");
  assert.equal(evalReview(g([f("2026-12-10", "주권매매거래정지 (회생절차개시신청)")]), KOSDAQ).status, "WARNING");
  // 무상증자 정지는 위험 신호가 아니다 — 판정에서도 목록에서도 뺀다
  const bonus = evalReview(g([f("2026-07-16", "주권매매거래정지 (무상증자)")]), KOSDAQ, market(barsEndingAt("2026-12-18", 120, () => 5000), 1e7));
  assert.equal(bonus.status, "NORMAL");
  assert.deepEqual(bonus.details, []);
  assert.equal(evalReview(g([f("2026-12-15", "주권매매거래정지 (무상증자)")]), KOSDAQ).status, "NORMAL");
  // 위험 사유라도 정지 뒤 거래가 이어졌으면 이미 풀린 것 (해제 공시가 따로 없어도)
  const resumed = evalReview(g([f("2026-09-01", "주권매매거래정지 (불성실공시법인 지정)")]), KOSDAQ, market(barsEndingAt("2026-12-18", 120, () => 5000), 1e7));
  assert.equal(resumed.status, "NORMAL");
  assert.ok(resumed.details?.some((d) => d.includes("거래 재개")));
  // 정지 뒤 거래량이 0 이면 아직 정지 중
  const haltedBars = barsEndingAt("2026-12-18", 120, () => 5000).map((b) => (b.date > "2026-12-01" ? { ...b, volume: 0 } : b));
  const halted = evalReview(g([f("2026-12-01", "주권매매거래정지 (감사의견 거절)")]), KOSDAQ, market(haltedBars, 1e7));
  assert.equal(halted.status, "WARNING");
  assert.match(halted.summary, /정지 중/);
  // 시세가 없으면 30일 안의 정지만 진행 중으로 본다
  assert.equal(evalReview(g([f("2026-08-01", "주권매매거래정지 (풍문 또는 보도 관련)")]), KOSDAQ).status, "NORMAL");
});

test("회생·파산", () => {
  const g = (krx: KrxFiling[]) => ({ krx, periodic: [] });
  assert.equal(evalRehabilitation(g([f("2026-12-09", "회생절차개시결정")]), KOSDAQ).status, "CRITICAL");
  assert.equal(evalRehabilitation(g([f("2026-12-09", "회생절차개시신청기각")]), KOSDAQ).status, "WARNING");
  assert.equal(evalRehabilitation(g([f("2026-12-09", "출자법인의회생절차및파산절차관련사실등발생")]), KOSDAQ).status, "WARNING");
});

test("정기보고서 미제출", () => {
  const p = (date: string, title: string) => ({ date, title, rcpNo: "1", ...parsePeriodicTitle(title)! });
  const filed = [p("2026-03-20", "사업보고서 (2025.12)"), p("2026-08-14", "반기보고서 (2026.06)"), p("2026-11-14", "분기보고서 (2026.09)")];
  assert.equal(evalPeriodicReports({ krx: [], periodic: filed }, KOSDAQ).status, "NORMAL");
  const missing = filed.slice(0, 2);
  const r = evalPeriodicReports({ krx: [], periodic: missing }, KOSDAQ);
  assert.equal(r.status, "CRITICAL");
  assert.match(r.summary, /분기보고서 \(2026\.09\) 미제출/);
  // 기한 전이면 아직 아님
  assert.equal(evalPeriodicReports({ krx: [], periodic: missing }, { market: "KOSDAQ", today: "2026-11-10" }).status, "NORMAL");
});

// ── 실적·감사 공시 본문 (네이버 공시 본문 텍스트에서 표 부분만) ──

const SEJONG_AUDIT =
  "감사보고서 제출 [지배회사 또는 지주회사의 연결재무제표 기준 감사의견 및 재무요건] 구분 당해사업연도 직전 사업연도 1. 연결 감사의견 등 - 감사의견 적정 적정 - 계속기업 존속불확실성 사유 해당여부 미해당 미해당 - 내부회계관리제도 감사(검토)의견 비적정 등 여부 - - 2. 감사의견과 관련 없는 계속기업 존속 불확실성 기재여부 미기재 미기재 3. 연결 재무내용(원) - 자산총계 355,959,702,129 494,009,116,106 - 부채총계 182,969,375,171 223,923,068,700 - 자본총계 172,990,326,958 270,086,047,406 - 자본금 60,000,000,000 210,000,000,000 4. 연결 손익내용(원) - 매출액 284,195,339,074 371,390,754,350 - 영업이익 -10,752,773,678 -12,136,039,289 - 법인세비용차감전계속사업이익 8,065,280,930 -31,626,511,219 - 당기순이익 8,009,050,060 -33,191,927,184 - 지배기업 소유주지분 순이익 8,097,205,967 -33,503,440,089 5. 연결대상 종속회사 수(단위 : 사) 7 8 6. 주요종속회사 수(단위 : 사) 1 1 [개별/별도재무제표 관련 감사의견 및 재무내용] 1. 감사의견 및 재무내용 당해사업연도 직전사업연도 가. 결산기간 시작일 2025-01-01 2024-01-01 종료일 2025-12-31 2024-12-31 나. 감사의견 등 - 감사의견 적정 적정 - 계속기업 존속불확실성 사유 해당여부 미해당 미해당 - 내부회계관리제도 감사(검토)의견 비적정 등 여부 미해당 미해당 다. 감사의견과 관련 없는 계속기업 존속 불확실성 기재여부 미기재 미기재 라. 주요 재무내용(단위 : 원) - 자산총계 271,946,236,199 428,847,032,003 - 부채총계 101,890,170,713 165,050,521,899 - 자본총계 170,056,065,486 263,796,510,104 - 자본금 60,000,000,000 210,000,000,000 - 매출액 115,848,946,258 170,552,498,868 - 영업이익 -12,457,560,671 -11,184,117,081 - 법인세비용차감전계속사업이익 9,245,257,130 -34,977,789,519 - 당기순이익 9,245,257,130 -35,015,861,364 2. 회계감사인명 예지회계법인 3. 감사보고서 수령일자 2026-03-18";

const KCT_AUDIT =
  "감사보고서 제출 [개별/별도재무제표 관련 감사의견 및 재무내용] 1. 감사의견 및 재무내용 당해사업연도 직전사업연도 가. 결산기간 시작일 2025-01-01 2024-01-01 종료일 2025-12-31 2024-12-31 나. 감사의견 등 - 감사의견 적정 적정 - 계속기업 존속불확실성 사유 해당여부 미해당 미해당 - 내부회계관리제도 감사(검토)의견 비적정 등 여부 미해당 미해당 다. 감사의견과 관련 없는 계속기업 존속 불확실성 기재여부 미기재 미기재 라. 주요 재무내용(단위 : 원) - 자산총계 55,763,435,898 53,180,330,601 - 부채총계 19,826,140,647 19,364,683,433 - 자본총계 35,937,295,251 33,815,647,168 - 자본금 8,575,000,000 8,575,000,000 - 매출액 23,089,563,975 11,668,311,681 - 영업이익 4,034,569,150 1,607,430,147 - 법인세비용차감전계속사업이익 3,422,640,312 1,043,711,341 - 당기순이익 2,770,864,474 876,166,366 2. 회계감사인명 한영회계법인 3. 감사보고서 수령일자 2026-03-18 4. 연결재무제표 제출대상 해당 여부 아니오 5. 기타 투자판단에 참고할 사항 - ※ 관련공시 - [자본잠식률] (단위 : %, 원) 구분 당해사업연도 직전사업연도 자본잠식률(%) =〔(자본금-자기자본)/자본금〕×100 - - 자기자본[지배회사 또는 지주회사인 경우에는 비지배지분 제외] 35,937,295,251 33,815,647,168 자본금 8,575,000,000 8,575,000,000 [최근 3사업연도의 법인세비용차감전계속사업손실률] (단위 : %, 원) 구분 당해사업연도 (T) 직전사업연도 (T-1) 전전사업연도 (T-2) (법인세비용차감전계속사업손실/자기자본)×100(%) - - - - - - 법인세비용차감전계속사업손실 - - - 리픽싱조건부 금융부채 평가손실 제외 여부 미해당 미해당 미해당 자기자본[지배회사 또는 지주회사인 경우에는 비지배지분 포함] 35,937,295,251 33,815,647,168 34,111,476,434 [최근 5사업연도의 영업손실] (단위 : 원) 구분 당해사업연도 (T) 직전사업연도 (T-1)";

const UBION_EARNINGS_CORRECTED =
  "정정신고(보고) 정정일자 2026-12-11 1. 정정관련 공시서류 매출액 또는 손익구조 30%(대규모법인은 15%)이상 변동 2. 정정관련 공시서류제출일 2026.11.13 3. 정정사유 외부감사 과정에서 재무제표 수정에 따른 정정 4. 정정사항 정정항목 정정전 정정후 영업이익 165,751,550 -28,665,451 법인세비용차감전계속사업이익 -5,524,014 -115,849,215 당기순이익 199,045,772 88,698,229 자산총계 21,936,871,640 22,206,220,492 부채총계 15,934,563,838 16,314,260,233 자본총계 6,002,307,802 5,891,960,259 영업이익 증감비율 -88.2% 적자전환 외부감사 과정에서 재무제표 수정에 따른 정정 매출액 또는 손익구조 30%(대규모법인은 15%)이상 변동 1. 재무제표의 종류 연결 2. 결산기간 당해사업연도 직전사업연도 - 시작일 2025-10-01 2024-10-01 - 종료일 2026-09-30 2025-09-30 3. 매출액 또는 손익구조변동내용(단위: 원) 당해사업연도 직전사업연도 증감금액 증감비율(%) 흑자적자전환여부 - 매출액 40,039,796,759 33,683,623,845 6,356,172,914 18.8 - - 영업이익 -28,665,451 1,409,644,188 -1,438,309,639 - 적자전환 - 법인세비용차감전계속사업이익 -115,849,215 1,426,944,602 -1,542,793,817 - 적자전환 - 당기순이익 88,698,229 1,312,011,905 -1,223,313,676 -93.2 - - 대규모법인여부 미해당 4. 재무현황(단위 : 원) 당해사업연도 직전사업연도 - 자산총계 22,206,220,492 22,673,264,529 - 부채총계 16,314,260,233 14,976,034,588 - 자본총계 5,891,960,259 7,697,229,941 - 자본금 1,971,279,900 1,971,280,000 5. 매출액 또는 손익구조 변동 주요원인";

const SILICON2_PROVISIONAL =
  "연결재무제표 기준 영업(잠정)실적(공정공시) 실적기간 당기실적 2026-07-01 ~ 2026-09-30 전기실적 2026-04-01 ~ 2026-06-30 전년동기실적 2025-07-01 ~ 2025-09-30 당기누계실적 2026-01-01 ~ 2026-09-30 전년동기누적실적 2025-01-01 ~ 2025-09-30 ※ 동 정보는 확정치가 아닌 잠정치로서 향후 확정치와는 다를 수 있음. 1. 연결실적내용 구분(단위 : 백만원, %) 당기실적 전기실적 전기대비 전년동기실적 전년동기대비 (26년 3분기) (26년 2분기) 증감율(%) 흑자적자전환여부 (25년 3분기) 증감율(%) 흑자적자전환여부 매출액 당해실적 424,363 402,597 5.4 - 299,375 41.7 - 누계실적 1,173,516 - - - 810,338 44.8 - 영업이익 당해실적 69,617 82,970 -16.1 - 63,073 10.4 - 누계실적 217,127 - - - 162,984 33.2 - 법인세비용차감전계속사업이익 당해실적 22,083 92,000 -76.0 - 70,780 -68.8 - 누계실적 185,799 - - - 162,815 14.1 - 당기순이익 당해실적 8,801 72,331 -87.8 - 58,404 -84.9 - 누계실적 135,478 - - - 132,788 2.0 - 지배기업 소유주지분 순이익 당해실적 8,801 72,331 -87.8 - 58,404 -84.9 - 누계실적 135,478 - - - 132,788 2.0 - - - - - - - - - 2. 정보제공내역 정보제공자 IR투자팀";

const KTALPHA_PROVISIONAL =
  "영업(잠정)실적(공정공시) 실적기간 당기실적 2026-07-01 ~ 2026-09-30 전기실적 2026-04-01 ~ 2026-06-30 전년동기실적 2025-07-01 ~ 2025-09-30 당기누계실적 2026-01-01 ~ 2026-09-30 전년동기누적실적 2025-01-01 ~ 2025-09-30 ※ 당해 정보는 확정치가 아닌 잠정치로 결산 결과 등에 따라 변경될 수 있음. 1. 실적내용 구분 (단위:백만원, %) 당기실적 전기실적 전기대비 전년동기실적 전년동기대비 (2026년3분기) (2026년2분기) 증감율(%) 흑자적자전환여부 (2025년3분기) 증감율(%) 흑자적자전환여부 매출액 당해실적 93,777 96,366 -2.7 - 96,300 -2.6 - 누계실적 286,301 - - - 292,912 -2.3 - 영업이익 당해실적 11,519 12,722 -9.5 - 11,346 1.5 - 누계실적 37,768 - - - 37,504 0.7 - 법인세비용차감전계속사업이익 당해실적 13,913 15,718 -11.5 - 13,754 1.2 - 누계실적 45,816 - - - 44,049 4.0 - 당기순이익 당해실적 11,051 13,322 -17.0 - 12,795 -13.6 - 누계실적 35,798 - - - 36,880 -2.9 - - - - - - - - - 2. 정보제공내역";

test("감사보고서 제출: 연결·별도, 감사의견, 기간", () => {
  const d = parseResultDisclosure(SEJONG_AUDIT, { title: "감사보고서제출", date: "2026-03-18" })!;
  assert.equal(d.source, "audit");
  assert.equal(d.periodEnd, "2025-12-31");
  assert.equal(d.months, 12);
  assert.equal(d.opinion, "적정");
  assert.equal(d.goingConcern, false);
  assert.equal(d.consolidated, true);
  assert.equal(d.revenueConsolidated, 284_195_339_074);
  assert.equal(d.revenueSeparate, 115_848_946_258);
  assert.equal(d.pretax, 8_065_280_930); // 연결
  assert.equal(d.operating, -10_752_773_678);
  assert.equal(d.equityTotal, 172_990_326_958);
  assert.equal(d.capital, 60_000_000_000);
});

test("감사보고서 제출: 별도만 + 거래소 자본잠식률·법차손률 표", () => {
  const d = parseResultDisclosure(KCT_AUDIT, { title: "감사보고서제출", date: "2026-03-18" })!;
  assert.equal(d.consolidated, false);
  assert.equal(d.revenueSeparate, 23_089_563_975);
  assert.equal(d.equity, 35_937_295_251);
  assert.equal(d.capital, 8_575_000_000);
  assert.deepEqual(d.pretaxLossTable, [
    { loss: null, equity: 35_937_295_251 },
    { loss: null, equity: 33_815_647_168 },
    { loss: null, equity: 34_111_476_434 },
  ]);
  // 의견거절이면 그 값
  const bad = parseResultDisclosure(KCT_AUDIT.replace("감사의견 적정 적정", "감사의견 의견거절 적정"), { title: "감사보고서제출", date: "2026-03-18" })!;
  assert.equal(bad.opinion, "의견거절");
});

test("손익구조 변동 (정정): 정정 표가 아니라 본문 값", () => {
  const d = parseResultDisclosure(UBION_EARNINGS_CORRECTED, { title: "[기재정정]매출액또는손익구조30%(대규모법인은15%)이상변동", date: "2026-12-11" })!;
  assert.equal(d.source, "earnings");
  assert.equal(d.consolidated, true);
  assert.equal(d.periodStart, "2025-10-01");
  assert.equal(d.periodEnd, "2026-09-30");
  assert.equal(d.months, 12);
  assert.equal(d.revenueConsolidated, 40_039_796_759);
  assert.equal(d.operating, -28_665_451);
  assert.equal(d.pretax, -115_849_215);
  assert.equal(d.equityTotal, 5_891_960_259);
  assert.equal(d.capital, 1_971_279_900);
});

test("잠정실적: 누계 실적, 단위 백만원", () => {
  const c = parseResultDisclosure(SILICON2_PROVISIONAL, { title: "연결재무제표기준영업(잠정)실적(공정공시)", date: "2026-11-11" })!;
  assert.equal(c.source, "provisional");
  assert.equal(c.consolidated, true);
  assert.equal(c.months, 9);
  assert.equal(c.revenueConsolidated, 1_173_516 * 1e6);
  assert.equal(c.operating, 217_127 * 1e6);
  assert.equal(c.pretax, 185_799 * 1e6);
  const s = parseResultDisclosure(KTALPHA_PROVISIONAL, { title: "영업(잠정)실적(공정공시)", date: "2026-11-11" })!;
  assert.equal(s.consolidated, false);
  assert.equal(s.revenueSeparate, 286_301 * 1e6);
  assert.equal(s.pretax, 45_816 * 1e6);
});

test("공시 실적을 스냅샷에 얹기: 새 사업연도·감사의견·잠정 분기", () => {
  const base = snap({
    latestInterim: interim("2025-09", 9, { equity: 40 * EOK, equityTotal: 41 * EOK }),
    auditAnnual: { opinion: "적정", reportName: "사업보고서 (2024.12)", rcpNo: "1" },
    annual: { reportName: "사업보고서 (2024.12)", rcpNo: "1", periodEnd: "2024-12", years: [year(2024), year(2023), year(2022)] },
  });
  const audit = parseResultDisclosure(KCT_AUDIT.replace("감사의견 적정 적정", "감사의견 한정 적정"), { title: "감사보고서제출", date: "2026-03-18" })!;
  const merged = withDisclosed({ ...base, disclosed: [audit] })!;
  assert.equal(merged.annual!.years[0].year, 2025);
  assert.equal(merged.annual!.years[0].provisional, "감사보고서");
  assert.equal(merged.annual!.years[1].year, 2024);
  assert.equal(merged.auditAnnual!.opinion, "한정");
  assert.equal(evalAuditOpinion(merged).status, "CRITICAL");
  // 매출 230억 — 2025 기준 30억 위
  assert.equal(evalRevenue(merged, KOSDAQ, 300 * EOK).summary, "2025(감사보고서) 매출액 231억 (기준 30억)");

  // 잠정실적(분기)만 — 자기자본은 직전 분기 값으로 채운다
  const prov = parseResultDisclosure(KTALPHA_PROVISIONAL, { title: "영업(잠정)실적(공정공시)", date: "2026-11-11" })!;
  const m2 = withDisclosed(snap({ latestInterim: interim("2026-06", 6), disclosed: [prov] }))!;
  assert.equal(m2.latestInterim!.periodEnd, "2026-09");
  assert.equal(m2.latestInterim!.provisional, "잠정");
  assert.equal(m2.latestInterim!.estimatedEquity, true);
  // 이미 반영된 기간의 공시는 무시
  const m3 = withDisclosed(snap({ latestInterim: interim("2026-09", 9), disclosed: [prov] }))!;
  assert.equal(m3.latestInterim!.provisional, undefined);
});

test("잠정 사업연도 실적으로 법차손 2회째", () => {
  const lossYear = (y: number) => year(y, { pretax: -60 * EOK, equity: 100 * EOK, equityTotal: 100 * EOK });
  const s = snap({
    annual: { reportName: "사업보고서 (2025.12)", rcpNo: "1", periodEnd: "2025-12", years: [lossYear(2025), year(2024), year(2023)] },
    latestInterim: interim("2026-09", 9, { equity: 50 * EOK, equityTotal: 50 * EOK }),
  });
  assert.equal(evalPretaxLoss(s, KOSDAQ).status, "WARNING");
  const earnings: Parameters<typeof withDisclosed>[0] = {
    ...s,
    disclosed: [
      {
        source: "earnings", date: "2027-02-20", title: "매출액또는손익구조30%(대규모법인은15%)이상변동",
        periodStart: "2026-01-01", periodEnd: "2026-12-31", months: 12, consolidated: true,
        revenueSeparate: null, revenueConsolidated: 40 * EOK, pretax: -45 * EOK, operating: -30 * EOK,
        equity: null, equityTotal: 30 * EOK, capital: 50 * EOK,
      },
    ],
  };
  const r = evalPretaxLoss(withDisclosed(earnings), { market: "KOSDAQ", today: "2027-02-21" });
  assert.equal(r.status, "CRITICAL");
  assert.ok(r.details![0].startsWith("2026(잠정): 법차손 45억 / 자기자본 30억"));
  // 자본잠식도 잠정 사업연도말로 판정 (자본총계 30억 / 자본금 50억 → 40%)
  assert.match(evalCapitalImpairment(withDisclosed(earnings), { market: "KOSDAQ", today: "2027-02-21" }).summary, /2026\(잠정\) 사업연도말 자본잠식률 40%/);
});
