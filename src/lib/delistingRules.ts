/**
 * 관리종목 지정 요건 — 기준표와 판정.
 *
 * 리스크 체크리스트(종목 상세)가 쓴다. 데이터를 받는 쪽은 riskData.ts, 저장은 riskCheck.ts.
 * 이 파일은 import 가 없는 순수 함수만 둔다 (`npm test` 가 바로 읽는다).
 *
 * 판정 단계: CRITICAL = 요건 충족(지정 사유), WARNING = 근접, NORMAL = 해당 없음,
 * NA = 그 시장에는 없는 요건, UNKNOWN = 데이터를 못 받아 판단 불가.
 *
 * 기준 (2026-12 확인. 시점이 정해진 것은 표로 두고 날짜로 고른다)
 *  - 시가총액: 30거래일 연속 미달 → 관리종목. 2026.7.1~ 코스닥 200억·코스피 300억,
 *    2028.1.1~ 300억·500억 (2026.11 거래소 예고로 2027.7 → 2028.1 연기, 금융위 승인 전).
 *    2027.1.1~ 최근 사업연도 법인세비용차감전계속사업이익이 코스닥 10억·코스피 30억 이상이면
 *    시총 요건 면제 (같은 예고안).
 *  - 주가: 보통주 종가 1,000원 미만 30거래일 연속 → 관리종목 (2026.7.1~, 두 시장).
 *  - 매출액(별도, 지주회사는 연결): 코스닥 30억 → 사업연도 2026 50억 · 2027 75억 · 2028~ 100억,
 *    코스피 50억 → 100억 · 200억 · 300억. 2026 사업연도부터 시총 코스닥 600억·코스피 1,000억
 *    이상이면 면제.
 *  - 자본잠식: 코스닥 사업연도말·반기말 자본잠식률 50% 이상 또는 자기자본 10억 미만,
 *    코스피 사업연도말 50% 이상. 반기말 완전자본잠식은 2026 반기부터 실질심사 사유.
 *  - 법인세비용차감전계속사업손실(코스닥): 최근 3사업연도 중 2사업연도에 자기자본의 50% 초과
 *    (10억 이상). 연결재무제표가 있으면 연결, 자기자본은 비지배지분 포함 자본총계
 *    (거래소 감사보고서 제출 공시의 계산표 기준). 자본잠식률은 지배기업 소유주지분.
 *  - 장기영업손실(4년 연속)은 2022년 코스닥 관리종목 요건에서 빠졌다 → 참고 지표로만 보인다.
 *  - 감사의견: 사업연도 비적정(한정·부적정·의견거절)은 관리종목/상장폐지 사유,
 *    반기 검토의견 부적정·의견거절은 관리종목.
 *  - 거래량: 월평균거래량이 유동주식수의 1% 미만 — 코스닥은 분기, 코스피는 반기 단위.
 *  - 불성실공시: 최근 1년 누계벌점 15점 → 2026.7.1~ 10점 이상이면 관리종목.
 *  - 정기보고서 미제출, 회생절차 개시신청·파산신청 → 관리종목. 횡령·배임은 실질심사 사유.
 *
 * 반영하지 못한 것: 기술특례·이익미실현 상장사 유예, 거래량 요건의 예외(분산 우량 등),
 * 지분분산·사외이사 요건. 판정 문구에 함께 적는다.
 */

export type Market = "KOSPI" | "KOSDAQ";
export type RiskStatus = "CRITICAL" | "WARNING" | "NORMAL" | "NA" | "UNKNOWN";

export interface RiskSource {
  label: string;
  url: string;
}

/** RiskCheckResult.value 에 JSON 으로 저장하는 내용 */
export interface RiskCheckValue {
  /** 한 줄 요약 — 실제 수치와 기준 */
  summary: string;
  /** 근거·계산 줄 */
  details?: string[];
  /** 요건 문구 (충족 기준 / 주의 기준) */
  rule?: string;
  sources?: RiskSource[];
  /** 기준 시점 (예: "2025 사업보고서", "2026-12-18 종가") */
  asOf?: string;
}

export interface RiskCheckOutcome extends RiskCheckValue {
  checkId: string;
  status: RiskStatus;
}

// ──────────────────────────────────────────────
// 입력 데이터 모양
// ──────────────────────────────────────────────

/** 한 시점의 재무 수치 (원). 손익은 그 기간 누적. 없으면 null. */
export interface FinFigures {
  /** 매출액 — 별도 */
  revenueSeparate: number | null;
  /** 매출액 — 연결 (연결재무제표가 없으면 null) */
  revenueConsolidated: number | null;
  /** 법인세비용차감전계속사업손익 — 연결 우선 */
  pretax: number | null;
  /** 영업손익 — 연결 우선 */
  operating: number | null;
  /** 자기자본 — 연결이면 지배기업 소유주지분, 아니면 자본총계 */
  equity: number | null;
  /** 자본총계 (연결이면 비지배지분 포함) */
  equityTotal: number | null;
  /** 자본금 */
  capital: number | null;
}

export interface FinYear extends FinFigures {
  /** 사업연도 (결산월이 속한 해) */
  year: number;
  /** 정기보고서 전 공시로 채운 값이면 그 출처 ("잠정", "감사보고서") */
  provisional?: string;
  /** 자기자본을 직전 분기말 값으로 채웠다 (잠정실적에는 자본이 없다) */
  estimatedEquity?: boolean;
}

export interface FinInterim extends FinFigures {
  kind: "half" | "quarter";
  provisional?: string;
  estimatedEquity?: boolean;
  /** 기간 말 "YYYY-MM" */
  periodEnd: string;
  /** 사업연도 시작부터 누적 개월 수 (1분기 3, 반기 6, 3분기 9) */
  months: number;
  /** 이 기간이 속한 사업연도 */
  fiscalYear: number;
  reportName: string;
  rcpNo: string;
}

export interface AuditOpinion {
  opinion: string;
  emphasis?: string | null;
  auditor?: string | null;
  reportName: string;
  rcpNo: string;
}

/** DART 정기보고서에서 받은 재무 스냅샷 (월 1회 갱신) */
export interface FinancialSnapshot {
  fetchedAt: string;
  corpCode: string;
  consolidated: boolean;
  annual: {
    reportName: string;
    rcpNo: string;
    /** 사업연도말 "YYYY-MM" */
    periodEnd: string;
    /** 최신 사업연도부터 (당기·전기·전전기) */
    years: FinYear[];
    /** 감사보고서 제출 공시의 거래소 법차손률 표 [T, T-1, T-2] */
    krxPretaxTable?: ResultDisclosure["pretaxLossTable"];
  } | null;
  /** 가장 최근 반기 */
  half: FinInterim | null;
  /** 가장 최근 분기·반기 (반기보다 새 분기보고서가 있으면 그것) */
  latestInterim: FinInterim | null;
  auditAnnual: AuditOpinion | null;
  auditHalf: AuditOpinion | null;
  /** 정기보고서보다 먼저 나온 실적·감사 공시 (잠정실적, 손익구조 변동, 감사보고서 제출) */
  disclosed?: ResultDisclosure[];
  /** 이 스냅샷을 만들 때 본 공시 접수번호 — 새 공시가 나오면 다시 받는다 */
  sourceKeys?: string[];
  /** 유동주식수 추정용 (보통주) */
  shares: {
    issued: number | null;
    treasury: number | null;
    majorHolders: number | null;
    reportName: string;
  } | null;
  errors: string[];
}

/**
 * 실적·감사 공시 본문에서 읽은 값 (원).
 *  - audit: 감사보고서 제출 (감사의견, 연결·별도 재무, 거래소 자본잠식률·법차손률 표)
 *  - earnings: 매출액 또는 손익구조 30%(15%) 이상 변동 (사업연도 실적, 자본총계·자본금)
 *  - provisional: 영업(잠정)실적(공정공시) (분기·누적 실적)
 */
export interface ResultDisclosure {
  source: "audit" | "earnings" | "provisional";
  date: string;
  title: string;
  rcpNo?: string;
  periodStart: string;
  periodEnd: string;
  months: number;
  /** 손익·자본 값이 연결 기준인지 */
  consolidated: boolean;
  revenueSeparate: number | null;
  revenueConsolidated: number | null;
  pretax: number | null;
  operating: number | null;
  /** 지배기업 소유주지분 (감사보고서 자본잠식률 표) */
  equity: number | null;
  equityTotal: number | null;
  capital: number | null;
  opinion?: string | null;
  goingConcern?: boolean | null;
  /** 거래소 법차손률 표 [T, T-1, T-2] (리픽싱 평가손실 제외 반영된 값) */
  pretaxLossTable?: Array<{ loss: number | null; equity: number | null }> | null;
}

/** 일별 시세 (오름차순) */
export interface DailyBar {
  date: string; // YYYY-MM-DD
  close: number;
  volume: number;
}

export interface MarketData {
  bars: DailyBar[];
  /** 현재 상장주식수 (보통주) — 시가총액 ÷ 현재가 */
  listedShares: number | null;
  /** 현재 시가총액 (원) */
  marketCap: number | null;
  asOf: string;
}

/** 거래소 공시 (DART pblntf_ty=I) */
export interface KrxFiling {
  date: string; // YYYY-MM-DD
  title: string;
  rcpNo?: string;
  /** 불성실공시법인지정 본문의 "최근 1년간 부과벌점" (못 읽으면 null) */
  penalty1y?: number | null;
}

/** 정기보고서 (DART pblntf_ty=A) */
export interface PeriodicFiling {
  date: string; // 접수일 YYYY-MM-DD
  title: string;
  rcpNo: string;
  kind: "annual" | "half" | "quarter";
  periodEnd: string; // YYYY-MM
}

export interface GovernanceData {
  krx: KrxFiling[] | null;
  periodic: PeriodicFiling[] | null;
}

// ──────────────────────────────────────────────
// 기준표
// ──────────────────────────────────────────────

interface Dated<T> {
  from: string;
  value: T;
  note?: string;
}

function at<T>(table: Dated<T>[], date: string): Dated<T> | null {
  let hit: Dated<T> | null = null;
  for (const row of table) if (row.from <= date) hit = row;
  return hit;
}

function nextAfter<T>(table: Dated<T>[], date: string): Dated<T> | null {
  return table.find((row) => row.from > date) ?? null;
}

/** 시가총액 기준 (억원). 2026.7.1 이전 구간은 다루지 않는다 (연속일수 계산이 거기서 멈춘다). */
export const MARKET_CAP_TABLE: Dated<Record<Market, number>>[] = [
  { from: "2026-07-01", value: { KOSPI: 300, KOSDAQ: 200 } },
  {
    from: "2028-01-01",
    value: { KOSPI: 500, KOSDAQ: 300 },
    note: "2026.11 거래소 예고 (2027.7 → 2028.1 연기, 금융위 승인 전)",
  },
];

/** 시총 요건 면제 — 최근 사업연도 법인세비용차감전계속사업이익 (억원) */
export const CAP_PROFIT_EXEMPT_TABLE: Dated<Record<Market, number>>[] = [
  { from: "2027-01-01", value: { KOSPI: 30, KOSDAQ: 10 }, note: "2026.11 거래소 예고, 금융위 승인 전" },
];

/** 동전주 기준 (원) */
export const MIN_PRICE_TABLE: Dated<number>[] = [{ from: "2026-07-01", value: 1000 }];

/** 불성실공시 누계벌점 (최근 1년) */
export const PENALTY_TABLE: Dated<number>[] = [
  { from: "2000-01-01", value: 15 },
  { from: "2026-07-01", value: 10 },
];

/** 사업연도별 매출액 기준 (억원) */
export function revenueThreshold(market: Market, fiscalYear: number): number {
  const steps = market === "KOSDAQ" ? [30, 50, 75, 100] : [50, 100, 200, 300];
  if (fiscalYear <= 2025) return steps[0];
  if (fiscalYear === 2026) return steps[1];
  if (fiscalYear === 2027) return steps[2];
  return steps[3];
}

/** 매출액 요건 면제 시총 (억원) — 2026 사업연도부터 */
export const REVENUE_EXEMPT_CAP: Record<Market, number> = { KOSPI: 1000, KOSDAQ: 600 };

/** 근접(주의) 배수 */
const NEAR = 1.5;

// ──────────────────────────────────────────────
// 표시 도우미
// ──────────────────────────────────────────────

const EOK = 1e8;

/** 원 → "12.3억" (1조 이상은 "1.2조") */
export function fmtEok(won: number | null | undefined): string {
  if (won === null || won === undefined || !Number.isFinite(won)) return "-";
  const eok = won / EOK;
  if (Math.abs(eok) >= 10000) return `${trimNum(eok / 10000, 2)}조`;
  return `${trimNum(eok, Math.abs(eok) >= 100 ? 0 : 1)}억`;
}

function trimNum(n: number, digits: number): string {
  return n.toLocaleString("ko-KR", { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

function pct(n: number, digits = 1): string {
  return `${trimNum(n, digits)}%`;
}

function dartUrl(rcpNo: string): string {
  return `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${rcpNo}`;
}

function src(label: string, rcpNo: string | undefined): RiskSource[] {
  return rcpNo ? [{ label, url: dartUrl(rcpNo) }] : [];
}

const DAY = 86_400_000;
const toMs = (d: string) => Date.parse(`${d}T00:00:00Z`);
const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (d: string, n: number) => ymd(toMs(d) + n * DAY);

/** "YYYY-MM" 의 말일 "YYYY-MM-DD" */
function monthEnd(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  return ymd(Date.UTC(y, m, 0));
}

/** "YYYY-MM" + n 개월 */
function addMonths(ym: string, n: number): string {
  const [y, m] = ym.split("-").map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
}

function worst(...s: RiskStatus[]): RiskStatus {
  const rank: Record<RiskStatus, number> = { CRITICAL: 4, WARNING: 3, UNKNOWN: 2, NORMAL: 1, NA: 0 };
  return s.reduce((a, b) => (rank[b] > rank[a] ? b : a), "NA" as RiskStatus);
}

/** 자본잠식률 (%) — 자기자본이 자본금 이상이면 0 */
export function impairmentRate(f: Pick<FinFigures, "equity" | "capital">): number | null {
  if (f.equity === null || f.capital === null || f.capital <= 0) return null;
  return Math.max(0, ((f.capital - f.equity) / f.capital) * 100);
}

/** "2026" · "2026(잠정)" */
export function yearLabel(y: FinYear): string {
  return y.provisional ? `${y.year}(${y.provisional})` : String(y.year);
}

// ──────────────────────────────────────────────
// 재무 (R1~R5)
// ──────────────────────────────────────────────

export interface EvalContext {
  market: Market;
  /** 판정일 (KST) YYYY-MM-DD */
  today: string;
}

function unknown(checkId: string, why: string): RiskCheckOutcome {
  return { checkId, status: "UNKNOWN", summary: why };
}

/** 사업연도 다음에 나온 반기·분기만 (사업보고서보다 옛 것은 버린다) */
function newerThanAnnual(snap: FinancialSnapshot, p: FinInterim | null): FinInterim | null {
  if (!p) return null;
  if (snap.annual && p.periodEnd <= snap.annual.periodEnd) return null;
  return p;
}

export function evalCapitalImpairment(snap: FinancialSnapshot | null, ctx: EvalContext): RiskCheckOutcome {
  const id = "R1";
  // 자기자본을 추정으로 채운 잠정 연도는 건너뛴다
  const years = snap?.annual?.years ?? [];
  const y = years.find((v) => !v.estimatedEquity);
  if (!snap || !y) return unknown(id, "사업보고서 재무 데이터를 받지 못했습니다");
  const fyeMm = snap.annual!.periodEnd.slice(5, 7);
  const yEnd = `${y.year}-${fyeMm}`;
  const after = (p: FinInterim | null) => (p && !p.estimatedEquity && p.periodEnd > yEnd ? p : null);
  const half = after(snap.half);
  const latest = after(snap.latestInterim);
  const kosdaq = ctx.market === "KOSDAQ";
  const yRcp = y === years[0] ? snap.annual?.rcpNo : undefined;

  type Pt = { label: string; f: FinFigures; rcpNo?: string; formal: boolean };
  const pts: Pt[] = [{ label: `${yearLabel(y)} 사업연도말`, f: y, rcpNo: yRcp, formal: true }];
  if (half) pts.push({ label: `${half.periodEnd.replace("-", ".")} 반기말`, f: half, rcpNo: half.rcpNo, formal: kosdaq });
  if (latest && latest !== half && latest.periodEnd !== half?.periodEnd) {
    pts.push({ label: `${latest.periodEnd.replace("-", ".")} 분기말`, f: latest, rcpNo: latest.rcpNo, formal: false });
  }

  const details: string[] = [];
  let status: RiskStatus = "NORMAL";
  // 요건 판정은 "가장 최근의 정식 기준 시점" (코스닥: 사업연도말·반기말, 코스피: 사업연도말)
  const formalPts = pts.filter((p) => p.formal);
  const decisive = formalPts[formalPts.length - 1];
  for (const p of pts) {
    const rate = impairmentRate(p.f);
    const eq = p.f.equity;
    details.push(
      `${p.label}: 자기자본 ${fmtEok(eq)} / 자본금 ${fmtEok(p.f.capital)} → 자본잠식률 ${rate === null ? "-" : pct(rate)}` +
        (p.formal ? "" : " (참고 시점)"),
    );
    const meets = (rate !== null && rate >= 50) || (kosdaq && eq !== null && eq < 10 * EOK);
    const near = (rate !== null && rate >= 25) || (kosdaq && eq !== null && eq < 20 * EOK);
    const full = p.f.equityTotal !== null && p.f.equityTotal <= 0;
    if (p === decisive && meets) status = worst(status, "CRITICAL");
    else if (meets || near) status = worst(status, "WARNING");
    // 반기말 완전자본잠식 — 2026 반기부터 실질심사 사유
    if (full && p.label.includes("반기말") && p.f === half && half.periodEnd >= "2026-06") {
      status = worst(status, "CRITICAL");
      details.push(`${p.label} 완전자본잠식 (자본총계 ${fmtEok(p.f.equityTotal)}) — 상장적격성 실질심사 사유`);
    }
  }
  const d = decisive.f;
  const rate = impairmentRate(d);
  return {
    checkId: id,
    status,
    summary:
      `${decisive.label} 자본잠식률 ${rate === null ? "-" : pct(rate)}` +
      (kosdaq ? ` · 자기자본 ${fmtEok(d.equity)}` : "") +
      ` (기준 50%${kosdaq ? " / 10억" : ""})`,
    details,
    rule: kosdaq
      ? "충족: 사업연도말·반기말 자본잠식률 50% 이상 또는 자기자본 10억 미만 · 주의: 25% 이상 또는 20억 미만"
      : "충족: 사업연도말 자본잠식률 50% 이상 · 주의: 25% 이상 또는 반기·분기말 50% 이상",
    sources: pts.flatMap((p) => src(p.label, p.rcpNo)),
    asOf: snap.annual?.reportName,
  };
}

export function evalRevenue(
  snap: FinancialSnapshot | null,
  ctx: EvalContext,
  marketCap: number | null,
): RiskCheckOutcome {
  const id = "R2";
  const y = snap?.annual?.years[0];
  if (!snap || !y) return unknown(id, "사업보고서 재무 데이터를 받지 못했습니다");
  const rev = y.revenueSeparate ?? y.revenueConsolidated;
  if (rev === null) return unknown(id, `${yearLabel(y)} 매출액 계정을 찾지 못했습니다`);
  const th = revenueThreshold(ctx.market, y.year);
  const exemptCap = REVENUE_EXEMPT_CAP[ctx.market];
  const capEok = marketCap === null ? null : marketCap / EOK;
  const details: string[] = [];
  const basis = y.revenueSeparate !== null ? "별도" : "연결";
  details.push(
    `${yearLabel(y)} 사업연도 매출액 ${fmtEok(rev)} (${basis})` +
      (y.revenueConsolidated !== null && y.revenueSeparate !== null ? ` · 연결 ${fmtEok(y.revenueConsolidated)}` : ""),
  );

  if (y.revenueSeparate === null && y.revenueConsolidated !== null && y.provisional) {
    details.push("잠정 공시에 연결 매출만 있습니다 — 요건은 별도 기준(지주회사는 연결)");
  }
  let status: RiskStatus = "NORMAL";
  if (rev < th * EOK) {
    // 지주회사는 연결 기준 — 연결로는 넘으면 단정하지 않는다
    if (y.revenueConsolidated !== null && y.revenueConsolidated >= th * EOK) {
      status = "WARNING";
      details.push(`별도 기준 미달, 연결 기준은 충족 — 지주회사면 연결 기준이라 해당하지 않습니다`);
    } else status = "CRITICAL";
  } else if (rev < th * NEAR * EOK) status = "WARNING";

  // 올해(다음 사업연도) 기준 — 최근 분기·반기 누적을 연환산해 본다
  const nextFy = y.year + 1;
  const nextTh = revenueThreshold(ctx.market, nextFy);
  const interim = newerThanAnnual(snap, snap.latestInterim);
  if (interim && interim.fiscalYear === nextFy) {
    const cum = interim.revenueSeparate ?? interim.revenueConsolidated;
    if (cum !== null && interim.months > 0) {
      const annualized = (cum * 12) / interim.months;
      details.push(
        `${nextFy} 사업연도 기준 ${nextTh}억 — ${interim.periodEnd.replace("-", ".")} 누적 ${fmtEok(cum)}${interim.provisional ? `(${interim.provisional})` : ""}, 연환산 ${fmtEok(annualized)}`,
      );
      if (annualized < nextTh * EOK) status = worst(status, "WARNING");
    }
  } else if (nextTh !== th) {
    details.push(`${nextFy} 사업연도부터 기준 ${nextTh}억`);
    if (rev < nextTh * EOK) status = worst(status, "WARNING");
  }

  // 시가총액 면제 (2026 사업연도부터)
  if (status !== "NORMAL" && y.year >= 2026 && capEok !== null && capEok >= exemptCap) {
    details.push(`시가총액 ${fmtEok(marketCap)} ≥ ${exemptCap}억 → 매출액 요건 면제`);
    status = "NORMAL";
  } else if (capEok !== null) {
    details.push(`면제 기준: 시가총액 ${exemptCap}억 이상 (2026 사업연도부터) · 현재 ${fmtEok(marketCap)}`);
  }
  details.push("기술특례·이익미실현 상장사의 상장 후 유예기간은 반영하지 않았습니다");

  return {
    checkId: id,
    status,
    summary: `${yearLabel(y)} 매출액 ${fmtEok(rev)} (기준 ${th}억)`,
    details,
    rule: `충족: 최근 사업연도 매출액 ${th}억 미만 · 주의: ${trimNum(th * NEAR, 0)}억 미만이거나 올해 기준(${nextTh}억)에 못 미칠 추세`,
    sources: src(snap.annual?.reportName ?? "사업보고서", snap.annual?.rcpNo),
    asOf: snap.annual?.reportName,
  };
}

/**
 * 법차손 요건 해당 여부 (코스닥). 자기자본은 비지배지분 포함 (감사보고서 제출 공시의
 * 거래소 법차손률 표 기준) — 연결 자본총계.
 */
function pretaxHit(loss: number | null, equity: number | null): { hit: boolean; ratio: number | null } {
  if (loss === null || loss <= 0 || equity === null) return { hit: false, ratio: null };
  const ratio = equity > 0 ? (loss / equity) * 100 : Infinity;
  return { hit: loss >= 10 * EOK && ratio > 50, ratio };
}

const lossOf = (f: FinFigures) => (f.pretax !== null && f.pretax < 0 ? -f.pretax : f.pretax === null ? null : 0);
const lossEquity = (f: FinFigures) => f.equityTotal ?? f.equity;

export function evalPretaxLoss(snap: FinancialSnapshot | null, ctx: EvalContext): RiskCheckOutcome {
  const id = "R3";
  if (ctx.market !== "KOSDAQ") {
    return { checkId: id, status: "NA", summary: "코스피에는 없는 요건입니다 (코스닥 전용)" };
  }
  const years = snap?.annual?.years ?? [];
  if (!snap || years.length === 0) return unknown(id, "사업보고서 재무 데이터를 받지 못했습니다");
  const details: string[] = [];
  // 감사보고서 제출 공시의 거래소 표가 있으면 그 값 (리픽싱 평가손실 제외가 반영돼 있다)
  const table = snap.annual?.krxPretaxTable;
  let hits = 0;
  const rows = years.slice(0, 3).map((y, i) => {
    const t = table?.[i];
    const loss = t ? (t.loss ?? 0) : lossOf(y);
    const equity = t?.equity ?? lossEquity(y);
    return { y, loss, equity, ...pretaxHit(loss, equity), fromTable: Boolean(t) };
  });
  for (const r of rows) {
    if (r.hit) hits++;
    details.push(
      `${yearLabel(r.y)}: 법차손 ${r.loss ? fmtEok(r.loss) : "없음"} / 자기자본 ${fmtEok(r.equity)}` +
        (r.ratio === null ? "" : ` → ${r.ratio === Infinity ? "자본잠식" : pct(r.ratio)}`) +
        (r.hit ? " ✔ 해당" : "") +
        (r.y.estimatedEquity ? " (자기자본은 직전 보고서 값)" : ""),
    );
  }
  if (table) details.push("감사보고서 제출 공시의 거래소 법차손률 표 값입니다 (리픽싱 금융부채 평가손실 제외 반영)");
  let status: RiskStatus = hits >= 2 ? "CRITICAL" : hits === 1 ? "WARNING" : "NORMAL";

  // 올해 누적 손실이 이미 요건 수준이면 — 다음 사업보고서에서 2회째가 될 수 있다
  const interim = newerThanAnnual(snap, snap.latestInterim);
  if (interim && interim.fiscalYear === years[0].year + 1) {
    const { hit, ratio } = pretaxHit(lossOf(interim), lossEquity(interim));
    details.push(
      `${interim.periodEnd.replace("-", ".")} 누적${interim.provisional ? `(${interim.provisional})` : ""} 법차손익 ${fmtEok(interim.pretax)} / 자기자본 ${fmtEok(lossEquity(interim))}` +
        (ratio === null ? "" : ` → ${ratio === Infinity ? "자본잠식" : pct(ratio)}`) +
        (hit ? " (이미 요건 수준)" : ""),
    );
    const recentHits = rows.slice(0, 2).filter((r) => r.hit).length;
    if (hit && recentHits >= 1) status = worst(status, "WARNING");
  }
  if (hits > 0 && !table) {
    details.push("CB 리픽싱 조건부 금융부채 평가손실은 법차손에서 빠집니다 — 거래소 판정 수치는 더 작을 수 있습니다");
  }
  details.push("자기자본은 비지배지분 포함(연결 자본총계) · 기술특례 상장사의 유예기간은 반영하지 않았습니다");
  return {
    checkId: id,
    status,
    summary: `최근 3사업연도 중 ${hits}회 해당 (기준 2회)`,
    details,
    rule: "충족: 최근 3사업연도 중 2사업연도에 법차손이 자기자본의 50% 초과·10억 이상 · 주의: 1회 해당이거나 올해 누적이 요건 수준",
    sources: src(snap.annual?.reportName ?? "사업보고서", snap.annual?.rcpNo),
    asOf: snap.annual?.reportName,
  };
}

export function evalOperatingLoss(snap: FinancialSnapshot | null): RiskCheckOutcome {
  const id = "R4";
  const years = snap?.annual?.years ?? [];
  if (!snap || years.length === 0) return unknown(id, "사업보고서 재무 데이터를 받지 못했습니다");
  let streak = 0;
  for (const y of years) {
    if (y.operating !== null && y.operating < 0) streak++;
    else break;
  }
  return {
    checkId: id,
    status: streak >= 3 ? "WARNING" : "NORMAL",
    summary: streak > 0 ? `최근 ${streak}년 연속 영업손실` : `${yearLabel(years[0])} 영업이익 ${fmtEok(years[0].operating)}`,
    details: [
      ...years.map((y) => `${yearLabel(y)}: 영업손익 ${fmtEok(y.operating)}`),
      "장기영업손실(4년 연속)은 2022년 관리종목 요건에서 빠졌습니다 — 참고 지표입니다",
    ],
    rule: "참고: 3년 이상 연속 영업손실이면 주의로 표시",
    sources: src(snap.annual?.reportName ?? "사업보고서", snap.annual?.rcpNo),
    asOf: snap.annual?.reportName,
  };
}

/** 감사·검토의견 분류 */
export function opinionGrade(text: string | null | undefined): "BAD" | "QUALIFIED" | "OK" | "NONE" {
  const t = (text ?? "").replace(/\s+/g, "");
  if (!t || t === "-") return "NONE";
  if (/의견거절|부적정/.test(t)) return "BAD";
  if (/한정/.test(t)) return "QUALIFIED";
  if (/적정/.test(t)) return "OK";
  return "NONE";
}

export function evalAuditOpinion(snap: FinancialSnapshot | null): RiskCheckOutcome {
  const id = "R5";
  if (!snap) return unknown(id, "감사의견 데이터를 받지 못했습니다");
  const a = snap.auditAnnual;
  const h = snap.auditHalf;
  if (!a && !h) return unknown(id, "감사의견 데이터를 받지 못했습니다");
  const details: string[] = [];
  let status: RiskStatus = "NORMAL";
  if (a) {
    const g = opinionGrade(a.opinion);
    details.push(`${a.reportName}: 감사의견 ${a.opinion || "-"}${a.auditor ? ` (${a.auditor})` : ""}`);
    if (g === "BAD" || g === "QUALIFIED") status = worst(status, "CRITICAL");
    if (a.emphasis && /계속\s*기업/.test(a.emphasis)) {
      status = worst(status, "WARNING");
      details.push("강조사항: 계속기업 존속능력 불확실성");
    }
  }
  if (h && (!snap.annual || h.reportName !== a?.reportName)) {
    const g = opinionGrade(h.opinion);
    details.push(`${h.reportName}: 검토의견 ${h.opinion || "-"}`);
    if (g === "BAD") status = worst(status, "CRITICAL");
    else if (g === "QUALIFIED") status = worst(status, "WARNING");
    if (h.emphasis && /계속\s*기업/.test(h.emphasis)) {
      status = worst(status, "WARNING");
      details.push("반기 강조사항: 계속기업 존속능력 불확실성");
    }
  }
  const head = a ? `사업연도 ${a.opinion || "-"}` : "";
  const tail = h ? `반기 ${h.opinion || "-"}` : "";
  return {
    checkId: id,
    status,
    summary: [head, tail].filter(Boolean).join(" · "),
    details,
    rule:
      "충족: 사업연도 감사의견 한정·부적정·의견거절, 반기 검토의견 부적정·의견거절 · 주의: 반기 한정, 계속기업 불확실성 강조",
    sources: [...src(a?.reportName ?? "", a?.rcpNo), ...src(h?.reportName ?? "", h?.rcpNo)].filter((s) => s.label),
    asOf: a?.reportName ?? h?.reportName,
  };
}

// ──────────────────────────────────────────────
// 시장 (M1~M3)
// ──────────────────────────────────────────────

/** 최근 거래일부터 거꾸로, 조건이 이어진 거래일 수 */
export function consecutiveBelow(
  bars: DailyBar[],
  value: (b: DailyBar) => number | null,
  threshold: (date: string) => number | null,
): { days: number; since: string | null } {
  let days = 0;
  let since: string | null = null;
  for (let i = bars.length - 1; i >= 0; i--) {
    const th = threshold(bars[i].date);
    const v = value(bars[i]);
    if (th === null || v === null || !(v < th)) break;
    days++;
    since = bars[i].date;
  }
  return { days, since };
}

export function evalMarketCap(
  m: MarketData | null,
  snap: FinancialSnapshot | null,
  ctx: EvalContext,
): RiskCheckOutcome {
  const id = "M1";
  const rule = at(MARKET_CAP_TABLE, ctx.today);
  if (!rule) return { checkId: id, status: "NA", summary: "판정일에 시행 중인 시가총액 기준이 없습니다" };
  if (!m || m.bars.length === 0 || !m.listedShares) return unknown(id, "시세·상장주식수를 받지 못했습니다");
  const th = rule.value[ctx.market];
  const shares = m.listedShares;
  const capOf = (b: DailyBar) => (b.close * shares) / EOK;
  const thAt = (date: string) => at(MARKET_CAP_TABLE, date)?.value[ctx.market] ?? null;
  const { days, since } = consecutiveBelow(m.bars, capOf, thAt);
  const last = m.bars[m.bars.length - 1];
  const capNow = m.marketCap !== null ? m.marketCap / EOK : capOf(last);
  const details: string[] = [
    `${last.date} 시가총액 ${fmtEok(capNow * EOK)} (상장주식수 ${shares.toLocaleString("ko-KR")}주)`,
  ];
  let status: RiskStatus = "NORMAL";
  if (days >= 30) status = "CRITICAL";
  else if (days > 0 || capNow < th * NEAR) status = "WARNING";
  if (days > 0) details.push(`${since}부터 ${days}거래일 연속 기준 미달`);

  const next = nextAfter(MARKET_CAP_TABLE, ctx.today);
  if (next) {
    const nth = next.value[ctx.market];
    details.push(`${next.from}부터 기준 ${nth}억${next.note ? ` (${next.note})` : ""}`);
    if (capNow < nth && toMs(next.from) - toMs(ctx.today) <= 183 * DAY) status = worst(status, "WARNING");
  }

  // 이익 면제 (2027.1.1~ 예고)
  const ex = at(CAP_PROFIT_EXEMPT_TABLE, ctx.today);
  const pretax = snap?.annual?.years[0]?.pretax ?? null;
  if (ex && status !== "NORMAL" && pretax !== null && pretax >= ex.value[ctx.market] * EOK) {
    details.push(
      `${snap?.annual?.years[0]?.year} 법차손익 ${fmtEok(pretax)} ≥ ${ex.value[ctx.market]}억 → 시총 요건 면제 (${ex.note})`,
    );
    status = "NORMAL";
  } else if (!ex) {
    const upcoming = nextAfter(CAP_PROFIT_EXEMPT_TABLE, ctx.today);
    if (upcoming) {
      details.push(
        `${upcoming.from}부터 법차손익(이익) ${upcoming.value[ctx.market]}억 이상이면 면제 예정 (${upcoming.note})` +
          (pretax !== null ? ` · 최근 ${fmtEok(pretax)}` : ""),
      );
    }
  }
  return {
    checkId: id,
    status,
    summary: `시가총액 ${fmtEok(capNow * EOK)} (기준 ${th}억)` + (days > 0 ? ` · ${days}거래일 연속 미달` : ""),
    details,
    rule: `충족: ${th}억 미만 30거래일 연속 · 주의: 미달 중이거나 ${trimNum(th * NEAR, 0)}억 미만`,
    asOf: `${last.date} 종가`,
  };
}

export function evalMinPrice(m: MarketData | null, ctx: EvalContext): RiskCheckOutcome {
  const id = "M2";
  const rule = at(MIN_PRICE_TABLE, ctx.today);
  if (!rule) return { checkId: id, status: "NA", summary: "판정일에 시행 중인 주가 기준이 없습니다" };
  if (!m || m.bars.length === 0) return unknown(id, "시세를 받지 못했습니다");
  const th = rule.value;
  const { days, since } = consecutiveBelow(
    m.bars,
    (b) => b.close,
    (date) => at(MIN_PRICE_TABLE, date)?.value ?? null,
  );
  const last = m.bars[m.bars.length - 1];
  let status: RiskStatus = "NORMAL";
  if (days >= 30) status = "CRITICAL";
  else if (days > 0 || last.close < th * NEAR) status = "WARNING";
  const lows = m.bars.slice(-60);
  const minClose = Math.min(...lows.map((b) => b.close));
  return {
    checkId: id,
    status,
    summary: `종가 ${last.close.toLocaleString("ko-KR")}원 (기준 ${th.toLocaleString("ko-KR")}원)` +
      (days > 0 ? ` · ${days}거래일 연속 미달` : ""),
    details: [
      ...(days > 0 ? [`${since}부터 ${days}거래일 연속 기준 미달`] : []),
      `최근 ${lows.length}거래일 최저 종가 ${minClose.toLocaleString("ko-KR")}원`,
      "관리종목 지정 후 90거래일 안에 45거래일 연속 1,000원 이상이어야 해제됩니다",
    ],
    rule: `충족: 종가 ${th.toLocaleString("ko-KR")}원 미만 30거래일 연속 · 주의: 미달 중이거나 ${(th * NEAR).toLocaleString("ko-KR")}원 미만`,
    asOf: `${last.date} 종가`,
  };
}

/** 달력 분기·반기 구간 [start, end] (YYYY-MM-DD) */
function periodOf(date: string, months: 3 | 6): { start: string; end: string; label: string } {
  const [y, m] = date.split("-").map(Number);
  const idx = Math.floor((m - 1) / months);
  const sm = idx * months + 1;
  const start = `${y}-${String(sm).padStart(2, "0")}-01`;
  const end = monthEnd(`${y}-${String(sm + months - 1).padStart(2, "0")}`);
  const label = months === 3 ? `${y}년 ${idx + 1}분기` : `${y}년 ${idx === 0 ? "상" : "하"}반기`;
  return { start, end, label };
}

/** 유동주식수 추정: 발행주식 − 자기주식 − 최대주주등 */
export function estimateFreeFloat(snap: FinancialSnapshot | null): number | null {
  const s = snap?.shares;
  if (!s || s.issued === null || s.majorHolders === null) return null;
  const ff = s.issued - (s.treasury ?? 0) - s.majorHolders;
  return ff > 0 ? ff : null;
}

export function evalVolume(
  m: MarketData | null,
  snap: FinancialSnapshot | null,
  ctx: EvalContext,
): RiskCheckOutcome {
  const id = "M3";
  if (!m || m.bars.length === 0) return unknown(id, "시세를 받지 못했습니다");
  const months: 3 | 6 = ctx.market === "KOSDAQ" ? 3 : 6;
  const unit = months === 3 ? "분기" : "반기";
  const ffEst = estimateFreeFloat(snap);
  const ff = ffEst ?? m.listedShares;
  if (!ff) return unknown(id, "유동주식수를 알 수 없습니다");
  const need = ff * 0.01;

  const cur = periodOf(ctx.today, months);
  const prev = periodOf(addDays(cur.start, -1), months);
  const sumIn = (s: string, e: string) =>
    m.bars.filter((b) => b.date >= s && b.date <= e).reduce((a, b) => a + b.volume, 0);
  const firstBar = m.bars[0].date;
  const details: string[] = [];
  let status: RiskStatus = "NORMAL";
  let summary = "";

  if (firstBar <= addDays(prev.start, 7)) {
    const avg = sumIn(prev.start, prev.end) / months;
    const ratio = (avg / ff) * 100;
    summary = `${prev.label} 월평균 ${Math.round(avg).toLocaleString("ko-KR")}주 = 유동주식의 ${pct(ratio, 2)} (기준 1%)`;
    if (avg < need) status = "CRITICAL";
    else if (avg < need * NEAR) status = "WARNING";
  } else {
    summary = "직전 " + unit + " 시세가 부족합니다";
    status = "UNKNOWN";
  }
  // 진행 중인 기간 — 지금까지의 월 환산
  const elapsedDays = (toMs(ctx.today) - toMs(cur.start)) / DAY + 1;
  if (elapsedDays >= 20) {
    const curAvg = (sumIn(cur.start, ctx.today) / elapsedDays) * 30.4;
    const r = (curAvg / ff) * 100;
    details.push(`${cur.label} (진행 중) 월 환산 ${Math.round(curAvg).toLocaleString("ko-KR")}주 = ${pct(r, 2)}`);
    if (curAvg < need) status = worst(status, "WARNING");
  }
  if (ffEst !== null) {
    const s = snap!.shares!;
    details.push(
      `유동주식수 ${ff.toLocaleString("ko-KR")}주 (추정: 발행 ${s.issued!.toLocaleString("ko-KR")} − 자기주식 ${(s.treasury ?? 0).toLocaleString("ko-KR")} − 최대주주등 ${s.majorHolders!.toLocaleString("ko-KR")}, ${s.reportName})`,
    );
  } else {
    details.push(`유동주식수를 몰라 상장주식수 ${ff.toLocaleString("ko-KR")}주로 계산했습니다 (실제보다 엄격)`);
    if (status === "CRITICAL") status = "WARNING";
  }
  details.push("거래량 요건의 예외(분산 우량 등)는 반영하지 않았습니다");
  return {
    checkId: id,
    status,
    summary,
    details,
    rule: `충족: ${unit} 월평균거래량이 유동주식수의 1% 미만 · 주의: 1.5% 미만이거나 진행 중인 ${unit}가 1% 미만`,
    asOf: `${m.bars[m.bars.length - 1].date} 까지`,
  };
}

// ──────────────────────────────────────────────
// 거버넌스 (G1~G6)
// ──────────────────────────────────────────────

const norm = (t: string) => t.replace(/\s+/g, "").replace(/[ㆍ·•∙]/g, "");

/** 회사 자신이 아닌 자회사·출자법인 건 */
const SUBSIDIARY = /자회사|종속회사|출자법인/;
/** 우선주만의 안내 — 보통주 판정과 무관 */
const PREFERRED = /우선주/;

function within(f: { date: string }, today: string, days: number): boolean {
  return f.date >= addDays(today, -days) && f.date <= today;
}

function filingSources(list: KrxFiling[], max = 4): RiskSource[] {
  return list
    .filter((f) => f.rcpNo)
    .slice(0, max)
    .map((f) => ({ label: `${f.date} ${f.title}`, url: dartUrl(f.rcpNo!) }));
}

/** 최신순 */
function newestFirst<T extends { date: string }>(list: T[]): T[] {
  return [...list].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

export function evalDisclosurePenalty(g: GovernanceData, ctx: EvalContext): RiskCheckOutcome {
  const id = "G1";
  if (!g.krx) return unknown(id, "거래소 공시 목록을 받지 못했습니다");
  const th = at(PENALTY_TABLE, ctx.today)!.value;
  const recent = newestFirst(g.krx.filter((f) => within(f, ctx.today, 365) && /불성실공시법인/.test(norm(f.title))));
  const designations = recent.filter((f) => /불성실공시법인지정(?!예고)/.test(norm(f.title)) && !/취소|유예|미지정/.test(f.title));
  const notices = recent.filter((f) => /지정예고/.test(norm(f.title)));
  const notDesignated = recent.filter((f) => /미지정|지정유예/.test(norm(f.title)));
  const latest = designations[0];
  const details: string[] = recent.slice(0, 6).map((f) => `${f.date} ${f.title}${f.penalty1y !== undefined && f.penalty1y !== null ? ` — 최근 1년 벌점 ${f.penalty1y}점` : ""}`);
  let status: RiskStatus = "NORMAL";
  let summary = "최근 1년 불성실공시법인 지정 없음";
  if (latest) {
    const p = latest.penalty1y;
    if (p === null || p === undefined) {
      status = "WARNING";
      summary = `최근 1년 지정 ${designations.length}회 · 누계벌점 확인 필요 (기준 ${th}점)`;
    } else {
      summary = `최근 1년 누계벌점 ${p}점 (기준 ${th}점) · 지정 ${designations.length}회`;
      status = p >= th ? "CRITICAL" : p > 0 || designations.length > 0 ? "WARNING" : "NORMAL";
    }
  }
  // 지정예고 뒤에 아직 지정이 없으면 — 벌점이 붙을 수 있다
  const pending = notices.find(
    (n) => within(n, ctx.today, 60) && ![...designations, ...notDesignated].some((d) => d.date >= n.date),
  );
  if (pending) {
    status = worst(status, "WARNING");
    if (!latest) summary = `불성실공시법인 지정예고 (${pending.date})`;
  }
  return {
    checkId: id,
    status,
    summary,
    details,
    rule: `충족: 최근 1년 누계벌점 ${th}점 이상 · 주의: 지정 이력이 있거나 지정예고 중`,
    sources: filingSources(recent),
  };
}

export function evalEmbezzlement(g: GovernanceData, ctx: EvalContext): RiskCheckOutcome {
  const id = "G2";
  if (!g.krx) return unknown(id, "거래소 공시 목록을 받지 못했습니다");
  const hits = newestFirst(g.krx.filter((f) => within(f, ctx.today, 365) && /횡령|배임/.test(norm(f.title))));
  const own = hits.filter((f) => !SUBSIDIARY.test(norm(f.title)));
  const status: RiskStatus = own.length > 0 ? "CRITICAL" : hits.length > 0 ? "WARNING" : "NORMAL";
  return {
    checkId: id,
    status,
    summary: hits.length ? `${hits[0].date} ${hits[0].title}` : "최근 1년 횡령·배임 공시 없음",
    details: [...hits.slice(0, 6).map((f) => `${f.date} ${f.title}`), ...(own.length ? ["횡령·배임은 상장적격성 실질심사 사유가 될 수 있습니다"] : [])],
    rule: "충족: 최근 1년 회사의 횡령·배임 혐의 공시 · 주의: 자회사 건",
    sources: filingSources(hits),
  };
}

export function evalRehabilitation(g: GovernanceData, ctx: EvalContext): RiskCheckOutcome {
  const id = "G3";
  if (!g.krx) return unknown(id, "거래소 공시 목록을 받지 못했습니다");
  const hits = newestFirst(g.krx.filter((f) => within(f, ctx.today, 365) && /회생절차|파산/.test(norm(f.title))));
  const own = hits.filter((f) => !SUBSIDIARY.test(norm(f.title)));
  let status: RiskStatus = own.length > 0 ? "CRITICAL" : hits.length > 0 ? "WARNING" : "NORMAL";
  // 최근 것이 종결·기각·취하면 진행 중은 아니다
  if (own.length && /종결|기각|취하/.test(norm(own[0].title))) status = "WARNING";
  return {
    checkId: id,
    status,
    summary: hits.length ? `${hits[0].date} ${hits[0].title}` : "최근 1년 회생절차·파산 공시 없음",
    details: hits.slice(0, 6).map((f) => `${f.date} ${f.title}`),
    rule: "충족: 최근 1년 회생절차 개시신청·파산신청 · 주의: 자회사 건이거나 절차 종결",
    sources: filingSources(hits),
  };
}

export function evalDesignation(g: GovernanceData, ctx: EvalContext): RiskCheckOutcome {
  const id = "G4";
  if (!g.krx) return unknown(id, "거래소 공시 목록을 받지 못했습니다");
  const rel = g.krx.filter((f) => within(f, ctx.today, 730) && !PREFERRED.test(norm(f.title)));
  const isRelease = (t: string) => /관리종목(지정)?해제/.test(t);
  const isWarn = (t: string) => /우려|예고|환기종목/.test(t);
  const isDesignate = (t: string) => /관리종목지정/.test(t) && !isRelease(t) && !isWarn(t) && !/사유해소/.test(t);
  // 회사가 직접 내는 "지정 사유 발생" 공시 (코스피 자본잠식·매출액, 반기 검토의견 등)
  const isTriggerFact = (t: string) =>
    /자본잠식\d+%이상|매출액\d+억원미만사실발생|반기검토의견부적정|완전자본잠식사실발생|감사의견(부적정|거절|한정)/.test(t);
  const isSoftFact = (t: string) => /매출액미달사실발생/.test(t) && !isTriggerFact(t);
  const isRelated = (t: string) =>
    /관리종목|환기종목|상장폐지우려|시가총액요건/.test(t) || isTriggerFact(t) || isSoftFact(t);

  // 오래된 것부터 지정/해제를 따라간다
  const events = [...rel].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  let designated: KrxFiling | null = null;
  const reasons: string[] = [];
  for (const f of events) {
    const t = norm(f.title);
    if (isDesignate(t)) {
      designated ??= f;
      reasons.push(f.title);
    } else if (isRelease(t)) {
      designated = null;
      reasons.length = 0;
    }
  }
  const facts = newestFirst(rel.filter((f) => within(f, ctx.today, 365) && isTriggerFact(norm(f.title))));
  const warns = newestFirst(
    rel.filter((f) => {
      const t = norm(f.title);
      return within(f, ctx.today, 180) && ((isWarn(t) && /관리종목|환기종목|상장폐지|시가총액/.test(t)) || isSoftFact(t));
    }),
  );
  const shown = newestFirst(rel.filter((f) => isRelated(norm(f.title))));
  let status: RiskStatus = "NORMAL";
  let summary = "관리종목 아님";
  if (designated) {
    status = "CRITICAL";
    summary = `관리종목 지정 중 (${designated.date}~)`;
  } else if (facts.length) {
    status = "CRITICAL";
    summary = `지정 사유 발생: ${facts[0].date} ${facts[0].title}`;
  } else if (warns.length) {
    status = "WARNING";
    summary = `${warns[0].date} ${warns[0].title}`;
  }
  return {
    checkId: id,
    status,
    summary,
    details: [...shown.slice(0, 8).map((f) => `${f.date} ${f.title}`), ...(designated ? reasons.map((r) => `지정 사유: ${r}`) : [])],
    rule:
      "충족: 관리종목 지정 후 해제 공시 없음, 또는 최근 1년 지정 사유 발생 공시 · 주의: 최근 6개월 관리종목 지정 우려·투자주의환기종목 안내",
    sources: filingSources(shown),
  };
}

/**
 * 매매거래정지 사유 구분. 제목은 "주권매매거래정지 (사유)".
 *  - 기술적 정지: 무상·유상증자, 병합·분할, 감자, 합병 등 주식 사무 절차 — 위험 신호가 아니다
 *  - 그 밖(실질심사, 불성실공시, 감사의견, 회생, 풍문·조회공시, 사유 없음 등)은 위험 쪽으로 본다
 */
const TECHNICAL_HALT =
  /무상증자|유상증자|주식배당|병합|분할|액면|감자|자본감소|전자등록|합병|주식교환|주식이전|상호변경|이전상장|권리락|배당락|기준가|영업양수도|단일판매|중요내용공시|공정공시|주권제출|신주상장|추가상장|명의개서/;

export function isTechnicalHalt(title: string): boolean {
  return TECHNICAL_HALT.test(norm(title));
}

/** 정지 공시 뒤에 거래가 있었나 — 해제 공시를 따로 내지 않는 정지도 많다 */
function tradedAfter(m: MarketData | null | undefined, date: string): boolean | null {
  if (!m || m.bars.length === 0) return null;
  return m.bars.some((b) => b.date > date && b.volume > 0);
}

export function evalReview(g: GovernanceData, ctx: EvalContext, m?: MarketData | null): RiskCheckOutcome {
  const id = "G5";
  if (!g.krx) return unknown(id, "거래소 공시 목록을 받지 못했습니다");
  const rel = newestFirst(g.krx.filter((f) => within(f, ctx.today, 365) && !PREFERRED.test(norm(f.title))));
  const reviewRe = /실질심사|상장폐지|기업심사위원회|코스닥시장위원회|개선기간|상장적격성/;
  const resolvedRe = /대상제외|상장유지|미해당|해당없음|제외결정|미진행|가처분인용/;
  const reviews = rel.filter((f) => reviewRe.test(norm(f.title)));
  // 기술적 정지(무상증자·병합 등)는 판정에도 목록에도 넣지 않는다
  const halts = rel.filter((f) => /매매거래정지/.test(norm(f.title)) && !isTechnicalHalt(f.title));
  let status: RiskStatus = "NORMAL";
  let summary = "최근 1년 실질심사·상장폐지 관련 공시 없음";
  if (reviews.length) {
    const latest = norm(reviews[0].title);
    status = resolvedRe.test(latest) ? "WARNING" : "CRITICAL";
    summary = `${reviews[0].date} ${reviews[0].title}`;
  }
  // 지금 정지 중인가: 가장 최근 정지 뒤에 해제 공시도, 거래도 없으면
  const lastHalt = halts.find((f) => !/정지해제/.test(norm(f.title)));
  const notes: string[] = [];
  if (lastHalt) {
    const released = halts.some((f) => /정지해제/.test(norm(f.title)) && f.date >= lastHalt.date);
    const traded = tradedAfter(m, lastHalt.date);
    // 시세가 없으면 30일 안의 정지만 진행 중으로 본다
    const ongoing = !released && (traded === null ? within(lastHalt, ctx.today, 30) : !traded);
    if (ongoing) {
      if (status !== "CRITICAL") summary = `매매거래정지 중: ${lastHalt.date} ${lastHalt.title}`;
      status = worst(status, "WARNING");
    } else if (!released && traded) {
      notes.push(`${lastHalt.date} 정지 뒤 거래 재개`);
    }
  }
  const shown = newestFirst([...new Set([...reviews, ...halts])]);
  return {
    checkId: id,
    status,
    summary,
    details: [...shown.slice(0, 8).map((f) => `${f.date} ${f.title}`), ...notes],
    rule:
      "충족: 상장적격성 실질심사·상장폐지 사유 발생 후 해소 공시 없음 · 주의: 지금 매매거래정지 중이거나 실질심사 대상 제외 이력 (무상증자·병합 등 기술적 정지는 제외)",
    sources: filingSources(shown),
  };
}

/** 정기보고서 기간 말과 제출 기한 — 사업 90일, 반기·분기 45일 (휴일 여유 3일) */
function dueDate(periodEnd: string, kind: PeriodicFiling["kind"]): string {
  return addDays(monthEnd(periodEnd), (kind === "annual" ? 90 : 45) + 3);
}

export function evalPeriodicReports(g: GovernanceData, ctx: EvalContext): RiskCheckOutcome {
  const id = "G6";
  if (!g.periodic) return unknown(id, "정기보고서 목록을 받지 못했습니다");
  if (g.periodic.length === 0) return unknown(id, "최근 정기보고서가 없습니다");
  const annuals = newestFirst(g.periodic.filter((p) => p.kind === "annual"));
  // 결산월 — 사업보고서 기간에서 (없으면 12월)
  const fyeMonth = annuals[0] ? Number(annuals[0].periodEnd.slice(5, 7)) : 12;
  // 판정일 전후 기간 말을 만들어, 기한이 지난 가장 최근 것을 고른다
  const [ty, tm] = ctx.today.split("-").map(Number);
  const candidates: Array<{ periodEnd: string; kind: PeriodicFiling["kind"]; due: string }> = [];
  for (let k = -24; k <= 0; k++) {
    const ym = addMonths(`${ty}-${String(tm).padStart(2, "0")}`, k);
    const mm = Number(ym.slice(5, 7));
    const off = (mm - fyeMonth + 12) % 12;
    if (off % 3 !== 0) continue;
    const kind: PeriodicFiling["kind"] = off === 0 ? "annual" : off === 6 ? "half" : "quarter";
    candidates.push({ periodEnd: ym, kind, due: dueDate(ym, kind) });
  }
  const overdue = candidates.filter((c) => c.due < ctx.today);
  const expected = overdue[overdue.length - 1];
  const filed = (pe: string) => g.periodic!.some((p) => p.periodEnd === pe);
  const latest = newestFirst(g.periodic)[0];
  const kindName = { annual: "사업보고서", half: "반기보고서", quarter: "분기보고서" } as const;
  if (expected && !filed(expected.periodEnd)) {
    return {
      checkId: id,
      status: "CRITICAL",
      summary: `${kindName[expected.kind]} (${expected.periodEnd.replace("-", ".")}) 미제출 — 기한 ${expected.due}`,
      details: [`최근 제출: ${latest.title} (${latest.date})`],
      rule: "충족: 정기보고서(사업·반기·분기)를 법정기한 안에 내지 않음",
      sources: [{ label: latest.title, url: dartUrl(latest.rcpNo) }],
    };
  }
  return {
    checkId: id,
    status: "NORMAL",
    summary: `최근 제출: ${latest.title} (${latest.date})`,
    rule: "충족: 정기보고서(사업·반기·분기)를 법정기한 안에 내지 않음",
    sources: [{ label: latest.title, url: dartUrl(latest.rcpNo) }],
  };
}

// ──────────────────────────────────────────────
// 실적·감사 공시 (정기보고서 전)
// ──────────────────────────────────────────────

/** 정기보고서보다 먼저 재무를 알려 주는 거래소 공시 제목 */
export const RESULT_TITLE = /잠정\)?\s*실적|손익구조\s*\d+%|감사보고서\s*제출/;

const NUM_TOKEN = String.raw`(-?\(?△?[\d,]+(?:\.\d+)?\)?|-)(?=\s|$)`;

function toNumber(tok: string | undefined): number | null {
  if (!tok || tok === "-") return null;
  const neg = /^-|^\(|△/.test(tok);
  const n = Number(tok.replace(/[-(),△\s]/g, ""));
  return Number.isFinite(n) ? (neg ? -n : n) : null;
}

/** label 바로 뒤 숫자 (괄호 꼬리 "(손실)" 허용). 없으면 null */
function numAfter(text: string, label: string, unit = 1): number | null {
  const m = text.match(new RegExp(label + String.raw`(?:\([^)]{0,10}\))?\s*` + NUM_TOKEN));
  const v = toNumber(m?.[1]);
  return v === null ? null : v * unit;
}

/** label 뒤 숫자 n 개 */
function numsAfter(text: string, label: string, n: number, unit = 1): Array<number | null> {
  const m = text.match(new RegExp(label + String.raw`(?:\([^)]{0,10}\))?` + String.raw`((?:\s*` + NUM_TOKEN + `){${n}})`));
  if (!m) return [];
  return m[1].trim().split(/\s+/).slice(0, n).map((t) => {
    const v = toNumber(t);
    return v === null ? null : v * unit;
  });
}

function unitOf(text: string): number {
  const m = text.match(/단위\s*[:：]?\s*(?:%\s*,\s*)?(백만원|천원|억원|원)|\((백만원|천원|억원|원)\)/);
  const u = m?.[1] ?? m?.[2];
  return u === "백만원" ? 1e6 : u === "천원" ? 1e3 : u === "억원" ? 1e8 : 1;
}

function lastMatchIndex(text: string, re: RegExp): number {
  const g = new RegExp(re.source, "g");
  let idx = -1;
  for (let m = g.exec(text); m; m = g.exec(text)) idx = m.index;
  return idx;
}

function between(text: string, start: RegExp, end?: RegExp): string {
  const i = text.search(start);
  if (i < 0) return "";
  const rest = text.slice(i);
  if (!end) return rest;
  const j = rest.slice(1).search(end);
  return j < 0 ? rest : rest.slice(0, j + 1);
}

function monthsOf(start: string, end: string): number {
  const [sy, sm] = start.split("-").map(Number);
  const [ey, em] = end.split("-").map(Number);
  return ey * 12 + em - (sy * 12 + sm) + 1;
}

const OPINION_RANK: Record<string, number> = { 적정: 0, 한정: 1, 부적정: 2, 의견거절: 3 };

/**
 * 실적·감사 공시 본문 → 값. 정정공시면 앞의 정정 표(정정전·정정후)를 건너뛰고 본문을 읽는다.
 */
export function parseResultDisclosure(
  text: string,
  meta: { title: string; date: string; rcpNo?: string },
): ResultDisclosure | null {
  const t = text.replace(/\s+/g, " ");
  const base = { date: meta.date, title: meta.title, rcpNo: meta.rcpNo };

  if (/감사보고서\s*제출/.test(meta.title)) {
    const fixAt = t.lastIndexOf("정정후");
    const body = fixAt >= 0 ? t.slice(fixAt).slice(Math.max(0, t.slice(fixAt).search(/\[(지배회사|개별\/별도)/))) : t;
    const con = between(body, /\[지배회사 또는 지주회사의 연결재무제표/, /\[개별\/별도재무제표/);
    const sep = between(body, /\[개별\/별도재무제표/, /\[자본잠식률\]/);
    const imp = between(body, /\[자본잠식률\]/, /\[최근 3사업연도/);
    const loss = between(body, /\[최근 3사업연도의 법인세비용차감전계속사업손실률\]/, /\[최근 5사업연도|\[손상차손/);
    const periodEnd = sep.match(/종료일\s*(\d{4}-\d{2}-\d{2})/)?.[1];
    const periodStart = sep.match(/시작일\s*(\d{4}-\d{2}-\d{2})/)?.[1];
    if (!periodEnd || !periodStart) return null;
    const opinions = [con, sep]
      .map((x) => x.match(/감사의견\s+(적정|한정|부적정|의견거절)/)?.[1])
      .filter((x): x is string => Boolean(x));
    const opinion = opinions.sort((a, b) => OPINION_RANK[b] - OPINION_RANK[a])[0] ?? null;
    const goingConcern =
      /계속기업\s*존속\s*불확실성\s*사유\s*해당여부\s*해당/.test(body) ||
      /계속기업\s*존속\s*불확실성\s*기재여부\s*기재/.test(body);
    const uc = unitOf(con);
    const us = unitOf(sep);
    const hasCon = con.length > 0;
    const pick = (label: string) => (hasCon ? numAfter(con, label, uc) : null) ?? numAfter(sep, label, us);
    const lossRows = loss ? numsAfter(loss, "법인세비용차감전계속사업손실", 3, unitOf(loss)) : [];
    const lossEq = loss ? numsAfter(loss, String.raw`자기자본\[[^\]]*포함\]`, 3, unitOf(loss)) : [];
    return {
      ...base,
      source: "audit",
      periodStart,
      periodEnd,
      months: monthsOf(periodStart, periodEnd),
      consolidated: hasCon,
      revenueSeparate: numAfter(sep, "매출액", us),
      revenueConsolidated: hasCon ? numAfter(con, "매출액", uc) : null,
      pretax: pick("법인세비용차감전계속사업(?:이익|손익|손실)"),
      operating: pick("영업(?:이익|손익|손실)"),
      equity: imp ? numAfter(imp, String.raw`자기자본\[[^\]]*제외\]`, unitOf(imp)) : hasCon ? null : numAfter(sep, "자본총계", us),
      equityTotal: pick("자본총계"),
      capital: numAfter(sep, "자본금", us) ?? (hasCon ? numAfter(con, "자본금", uc) : null),
      opinion,
      goingConcern,
      pretaxLossTable: lossRows.length === 3 ? lossRows.map((l, i) => ({ loss: l, equity: lossEq[i] ?? null })) : null,
    };
  }

  if (/손익구조/.test(meta.title)) {
    const at = lastMatchIndex(t, /재무제표의\s*종류/);
    if (at < 0) return null;
    const body = t.slice(at);
    const consolidated = /^재무제표의\s*종류\s*연결/.test(body);
    const periodStart = body.match(/시작일\s*(\d{4}-\d{2}-\d{2})/)?.[1];
    const periodEnd = body.match(/종료일\s*(\d{4}-\d{2}-\d{2})/)?.[1];
    if (!periodStart || !periodEnd) return null;
    const cut = body.search(/재무현황/);
    const sec3 = cut > 0 ? body.slice(0, cut) : body;
    const sec4 = cut > 0 ? body.slice(cut) : "";
    const u3 = unitOf(sec3);
    const u4 = unitOf(sec4);
    const revenue = numAfter(sec3, "(?:매출액|영업수익)", u3);
    const equityTotal = numAfter(sec4, "자본총계", u4);
    return {
      ...base,
      source: "earnings",
      periodStart,
      periodEnd,
      months: monthsOf(periodStart, periodEnd),
      consolidated,
      revenueSeparate: consolidated ? null : revenue,
      revenueConsolidated: consolidated ? revenue : null,
      pretax: numAfter(sec3, "법인세비용차감전계속사업(?:이익|손익|손실)", u3),
      operating: numAfter(sec3, "영업(?:이익|손익|손실)", u3),
      equity: consolidated ? null : equityTotal,
      equityTotal,
      capital: numAfter(sec4, "자본금", u4),
    };
  }

  if (/잠정\)?\s*실적/.test(meta.title)) {
    const at = lastMatchIndex(t, /실적기간/);
    if (at < 0) return null;
    const body = t.slice(at);
    const cum = body.match(/당기누계실적\s*(\d{4}-\d{2}-\d{2})\s*~\s*(\d{4}-\d{2}-\d{2})/);
    const cur = body.match(/당기실적\s*(\d{4}-\d{2}-\d{2})\s*~\s*(\d{4}-\d{2}-\d{2})/);
    const period = cum ?? cur;
    if (!period) return null;
    const unit = unitOf(body);
    const labels = ["(?:매출액|영업수익)", "영업(?:이익|손익|손실)", "법인세비용차감전계속사업(?:이익|손익|손실)", "당기순(?:이익|손익|손실)", "지배기업", "2\\.\\s*정보제공"];
    const value = (i: number): number | null => {
      const seg = between(body, new RegExp(labels[i]), new RegExp(labels.slice(i + 1).join("|")));
      if (!seg) return null;
      const acc = cum ? numAfter(seg, "누계실적", unit) : null;
      return acc ?? numAfter(seg, "당해실적", unit);
    };
    const consolidated = /연결/.test(meta.title) || /연결실적내용/.test(body);
    const revenue = value(0);
    return {
      ...base,
      source: "provisional",
      periodStart: period[1],
      periodEnd: period[2],
      months: monthsOf(period[1], period[2]),
      consolidated,
      revenueSeparate: consolidated ? null : revenue,
      revenueConsolidated: consolidated ? revenue : null,
      pretax: value(2),
      operating: value(1),
      equity: null,
      equityTotal: null,
      capital: null,
    };
  }
  return null;
}

/**
 * 정기보고서 스냅샷에 그 뒤에 나온 실적·감사 공시를 얹는다.
 *  - 사업연도 실적(12개월)이 최근 사업보고서보다 새 연도면 그 해를 맨 앞 연도로 (감사보고서 > 손익구조 > 잠정 순)
 *  - 분기 누적 실적이 최근 분기·반기보고서보다 새 기간이면 최근 분기로
 * 잠정실적에는 자본이 없어 자기자본은 직전 보고서 값으로 채우고 estimatedEquity 로 표시한다.
 */
export function withDisclosed(snap: FinancialSnapshot | null): FinancialSnapshot | null {
  const ds = snap?.disclosed;
  if (!snap || !ds?.length) return snap;
  const out: FinancialSnapshot = { ...snap };
  const fyeMm = snap.annual?.periodEnd.slice(5, 7) ?? "12";
  const fyOf = (periodEnd: string) => {
    const [y, m] = periodEnd.split("-").map(Number);
    return m <= Number(fyeMm) ? y : y + 1;
  };
  const prio = (d: ResultDisclosure) => (d.source === "audit" ? 0 : d.source === "earnings" ? 1 : 2);
  const order = (a: ResultDisclosure, b: ResultDisclosure) => prio(a) - prio(b) || (a.date < b.date ? 1 : a.date > b.date ? -1 : 0);
  const first = <K extends keyof ResultDisclosure>(group: ResultDisclosure[], k: K) =>
    (group.map((d) => d[k]).find((v) => v !== null && v !== undefined) ?? null) as ResultDisclosure[K] | null;
  const lastKnown: FinFigures | null = snap.latestInterim ?? snap.half ?? snap.annual?.years[0] ?? null;

  const latestYear = snap.annual?.years[0]?.year ?? 0;
  const annualDs = ds.filter((d) => d.months >= 12 && fyOf(d.periodEnd) > latestYear);
  if (annualDs.length) {
    const fy = Math.max(...annualDs.map((d) => fyOf(d.periodEnd)));
    const group = annualDs.filter((d) => fyOf(d.periodEnd) === fy).sort(order);
    const head = group[0];
    const equity = (first(group, "equity") as number | null) ?? (first(group, "equityTotal") as number | null);
    const year: FinYear = {
      year: fy,
      revenueSeparate: first(group, "revenueSeparate") as number | null,
      revenueConsolidated: first(group, "revenueConsolidated") as number | null,
      pretax: first(group, "pretax") as number | null,
      operating: first(group, "operating") as number | null,
      equity: equity ?? lastKnown?.equity ?? null,
      equityTotal: (first(group, "equityTotal") as number | null) ?? lastKnown?.equityTotal ?? null,
      capital: (first(group, "capital") as number | null) ?? lastKnown?.capital ?? null,
      provisional: head.source === "audit" ? "감사보고서" : "잠정",
      ...(equity === null ? { estimatedEquity: true } : {}),
    };
    const audit = group.find((d) => d.source === "audit");
    out.annual = {
      reportName: `${head.title} (${head.date})`,
      rcpNo: head.rcpNo ?? "",
      periodEnd: head.periodEnd.slice(0, 7),
      years: [year, ...(snap.annual?.years ?? [])].slice(0, 3),
      krxPretaxTable: audit?.pretaxLossTable ?? null,
    };
    if (audit?.opinion) {
      out.auditAnnual = {
        opinion: audit.opinion,
        emphasis: audit.goingConcern ? "계속기업 존속불확실성 사유 해당" : null,
        auditor: null,
        reportName: `감사보고서 제출 (${audit.date})`,
        rcpNo: audit.rcpNo ?? "",
      };
    }
  }

  const interimFloor = [snap.latestInterim?.periodEnd, snap.half?.periodEnd, out.annual?.periodEnd].filter(Boolean).sort().pop() ?? "";
  const interimDs = ds.filter((d) => d.months < 12 && d.periodEnd.slice(0, 7) > interimFloor);
  if (interimDs.length) {
    const pe = interimDs.map((d) => d.periodEnd).sort().pop()!;
    const group = interimDs.filter((d) => d.periodEnd === pe).sort(order);
    const head = group[0];
    out.latestInterim = {
      kind: "quarter",
      periodEnd: pe.slice(0, 7),
      months: head.months,
      fiscalYear: fyOf(pe.slice(0, 7)),
      reportName: `${head.title} (${head.date})`,
      rcpNo: head.rcpNo ?? "",
      revenueSeparate: first(group, "revenueSeparate") as number | null,
      revenueConsolidated: first(group, "revenueConsolidated") as number | null,
      pretax: first(group, "pretax") as number | null,
      operating: first(group, "operating") as number | null,
      equity: lastKnown?.equity ?? null,
      equityTotal: lastKnown?.equityTotal ?? null,
      capital: lastKnown?.capital ?? null,
      provisional: "잠정",
      estimatedEquity: true,
    };
  }
  return out;
}

// ──────────────────────────────────────────────
// 전체
// ──────────────────────────────────────────────

export interface RiskInputs {
  financial: FinancialSnapshot | null;
  market: MarketData | null;
  governance: GovernanceData;
}

export function evaluateAll(inputs: RiskInputs, ctx: EvalContext): RiskCheckOutcome[] {
  const fin = withDisclosed(inputs.financial);
  const cap = inputs.market?.marketCap ?? null;
  return [
    evalCapitalImpairment(fin, ctx),
    evalRevenue(fin, ctx, cap),
    evalPretaxLoss(fin, ctx),
    evalOperatingLoss(fin),
    evalAuditOpinion(fin),
    evalMarketCap(inputs.market, fin, ctx),
    evalMinPrice(inputs.market, ctx),
    evalVolume(inputs.market, fin, ctx),
    evalDisclosurePenalty(inputs.governance, ctx),
    evalEmbezzlement(inputs.governance, ctx),
    evalRehabilitation(inputs.governance, ctx),
    evalDesignation(inputs.governance, ctx),
    evalReview(inputs.governance, ctx, inputs.market),
    evalPeriodicReports(inputs.governance, ctx),
  ];
}

/** "사업보고서 (2025.12)" / "[기재정정]반기보고서 (2026.06)" → 종류·기간 */
export function parsePeriodicTitle(title: string): { kind: PeriodicFiling["kind"]; periodEnd: string } | null {
  const m = title.match(/(사업|반기|분기)보고서\s*\((\d{4})\.(\d{2})\)/);
  if (!m) return null;
  const kind = m[1] === "사업" ? "annual" : m[1] === "반기" ? "half" : "quarter";
  return { kind, periodEnd: `${m[2]}-${m[3]}` };
}

/** 불성실공시법인지정 본문 → "최근 1년간 ... 부과벌점(당해 부과벌점 포함) 3.0" */
export function parsePenalty1y(text: string): number | null {
  const t = text.replace(/\s+/g, " ");
  const m =
    t.match(/최근\s*1\s*년간[^0-9]{0,60}?부과벌점[^0-9]{0,30}?(\d+(?:\.\d+)?)/) ??
    t.match(/누계\s*벌점[^0-9]{0,20}?(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : null;
}
