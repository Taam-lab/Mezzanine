/**
 * 리스크 체크리스트(관리종목 요건)용 데이터 수집.
 *
 *  - 재무: OpenDART 정기보고서 (fnlttSinglAcntAll 연결·별도, 감사의견, 주식총수, 최대주주)
 *  - 실적·감사 공시(잠정실적, 손익구조 변동, 감사보고서 제출)와 불성실공시 벌점: 거래소 공시 본문.
 *    거래소 공시는 DART 원본파일(document.xml)이 없고 운영에서는 dart.fss.or.kr 웹사이트가
 *    막혀서 네이버 공시 본문으로 읽는다.
 *  - 거래소 공시·정기보고서 목록: OpenDART list.json (pblntf_ty=I, A)
 *  - 시세: 네이버 일봉·시가총액
 *
 * 판정은 delistingRules.ts.
 */
import {
  RESULT_TITLE,
  parsePenalty1y,
  parsePeriodicTitle,
  parseResultDisclosure,
  type AuditOpinion,
  type DailyBar,
  type FinFigures,
  type FinInterim,
  type FinYear,
  type FinancialSnapshot,
  type KrxFiling,
  type MarketData,
  type PeriodicFiling,
  type ResultDisclosure,
} from "./delistingRules";
import { fetchDisclosureBodyText, htmlToText } from "./dartScrape";

const DART = "https://opendart.fss.or.kr/api";

/** 오늘(KST)에서 daysAgo 일 전 → YYYYMMDD */
function kstYmd(daysAgo = 0): string {
  return new Date(Date.now() + 9 * 3600_000 - daysAgo * 86_400_000).toISOString().slice(0, 10).replace(/-/g, "");
}

export function kstToday(): string {
  return new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
}

const isoOf = (yyyymmdd: string) => `${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6, 8)}`;

interface DartResponse<T> {
  status?: string;
  message?: string;
  total_page?: number;
  list?: T[];
}

/** OpenDART JSON. 013(데이터 없음)은 빈 목록, 그 밖의 오류는 throw. */
async function dartJson<T>(
  api: string,
  params: Record<string, string>,
  apiKey: string,
  timeoutMs = 8000,
): Promise<DartResponse<T>> {
  const qs = new URLSearchParams({ crtfc_key: apiKey, ...params });
  const res = await fetch(`${DART}/${api}?${qs.toString()}`, {
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`${api}: HTTP ${res.status}`);
  const data = (await res.json()) as DartResponse<T>;
  if (data.status === "013") return { ...data, list: [] };
  if (data.status && data.status !== "000") throw new Error(`${api}: ${data.status} ${data.message ?? ""}`.trim());
  return data;
}

interface ListRow {
  rcept_no: string;
  rcept_dt: string;
  report_nm: string;
}

async function fetchDartList(
  corpCode: string,
  apiKey: string,
  opts: { type: string; days: number; maxPages: number },
): Promise<ListRow[]> {
  const out: ListRow[] = [];
  for (let page = 1; page <= opts.maxPages; page++) {
    const data = await dartJson<ListRow>(
      "list.json",
      {
        corp_code: corpCode,
        bgn_de: kstYmd(opts.days),
        end_de: kstYmd(0),
        pblntf_ty: opts.type,
        page_count: "100",
        page_no: String(page),
      },
      apiKey,
    );
    out.push(...(data.list ?? []));
    if (!data.total_page || page >= data.total_page) break;
  }
  return out;
}

/** 거래소 공시 (최근 2년) */
export async function fetchKrxFilings(corpCode: string, apiKey: string): Promise<KrxFiling[]> {
  const rows = await fetchDartList(corpCode, apiKey, { type: "I", days: 730, maxPages: 3 });
  return rows.map((r) => ({ date: isoOf(r.rcept_dt), title: r.report_nm.trim(), rcpNo: r.rcept_no }));
}

/** 정기보고서 (최근 약 1년 반) */
export async function fetchPeriodicFilings(corpCode: string, apiKey: string): Promise<PeriodicFiling[]> {
  const rows = await fetchDartList(corpCode, apiKey, { type: "A", days: 550, maxPages: 1 });
  const out: PeriodicFiling[] = [];
  for (const r of rows) {
    const p = parsePeriodicTitle(r.report_nm);
    if (p) out.push({ date: isoOf(r.rcept_dt), title: r.report_nm.trim(), rcpNo: r.rcept_no, ...p });
  }
  return out;
}

// ──────────────────────────────────────────────
// 재무 (fnlttSinglAcntAll)
// ──────────────────────────────────────────────

interface AcntRow {
  sj_div: string;
  account_id: string;
  account_nm: string;
  thstrm_amount?: string;
  thstrm_add_amount?: string;
  frmtrm_amount?: string;
  bfefrmtrm_amount?: string;
}

/** "1,234" · "-1234" · "(1,234)" → number */
export function amount(s: string | undefined | null): number | null {
  if (s === undefined || s === null) return null;
  const t = s.replace(/,/g, "").trim();
  if (t === "" || t === "-") return null;
  const neg = /^\(.*\)$/.test(t);
  const n = Number(t.replace(/[()]/g, ""));
  if (!Number.isFinite(n)) return null;
  return neg ? -n : n;
}

type Col = "thstrm" | "frmtrm" | "bfefrmtrm";

const cleanName = (n: string) => n.replace(/\s+/g, "").replace(/^[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩIVX\d]+\.?/, "");

function pick(
  rows: AcntRow[],
  sj: string[],
  ids: string[],
  name: RegExp,
  col: Col,
  cumulative = false,
): number | null {
  const cand = rows.filter((r) => sj.includes(r.sj_div));
  const row =
    ids.map((id) => cand.find((r) => r.account_id === id)).find(Boolean) ??
    cand.find((r) => name.test(cleanName(r.account_nm)));
  if (!row) return null;
  if (col === "thstrm") return cumulative ? amount(row.thstrm_add_amount) ?? amount(row.thstrm_amount) : amount(row.thstrm_amount);
  if (col === "frmtrm") return amount(row.frmtrm_amount);
  return amount(row.bfefrmtrm_amount);
}

const IS = ["IS", "CIS"];
const BS = ["BS"];
const ACC = {
  revenue: { ids: ["ifrs-full_Revenue", "ifrs_Revenue"], name: /^(매출액|수익\(매출액\)|영업수익|매출|매출수익|수익)$/ },
  pretax: {
    ids: ["ifrs-full_ProfitLossBeforeTax", "ifrs_ProfitLossBeforeTax"],
    name: /^(?!.*중단).*법인세(비용)?차감전/,
  },
  operating: { ids: ["dart_OperatingIncomeLoss"], name: /^영업(이익|손실|손익)/ },
  equityTotal: { ids: ["ifrs-full_Equity", "ifrs_Equity"], name: /^자본총계$/ },
  equityOwners: {
    ids: ["ifrs-full_EquityAttributableToOwnersOfParent", "ifrs_EquityAttributableToOwnersOfParent"],
    name: /지배기업(의)?(소유주|소유지분|주주)/,
  },
  capital: { ids: ["ifrs-full_IssuedCapital", "ifrs_IssuedCapital"], name: /^자본금$/ },
};

/** 한 시점(col)의 수치. con = 연결 행(없으면 null), sep = 별도 행 */
function figures(con: AcntRow[] | null, sep: AcntRow[], col: Col, cumulative: boolean): FinFigures {
  const main = con ?? sep;
  const g = (rows: AcntRow[] | null, k: keyof typeof ACC, sj: string[]) =>
    rows ? pick(rows, sj, ACC[k].ids, ACC[k].name, col, cumulative && sj === IS) : null;
  const equityTotal = g(main, "equityTotal", BS);
  const equityOwners = con ? g(con, "equityOwners", BS) : null;
  return {
    revenueSeparate: g(sep, "revenue", IS),
    revenueConsolidated: g(con, "revenue", IS),
    pretax: g(main, "pretax", IS),
    operating: g(main, "operating", IS),
    equity: equityOwners ?? equityTotal,
    equityTotal,
    capital: g(sep, "capital", BS) ?? g(con, "capital", BS),
  };
}

const REPRT = { annual: "11011", half: "11012", q1: "11013", q3: "11014" } as const;

/** 같은 (종류, 기간) 의 정정본 중 최신 */
function latestOf(list: PeriodicFiling[], kind: PeriodicFiling["kind"]): PeriodicFiling | null {
  return (
    [...list]
      .filter((p) => p.kind === kind)
      .sort((a, b) => (a.periodEnd !== b.periodEnd ? (a.periodEnd < b.periodEnd ? 1 : -1) : a.date < b.date ? 1 : -1))[0] ??
    null
  );
}

/**
 * 재무 스냅샷의 근거가 되는 공시 접수번호 — 최신 사업·반기·분기보고서.
 * 이 중 하나라도 스냅샷에 없으면 새 보고서가 나온 것이니 재무를 다시 받는다.
 */
export function periodicSourceKeys(periodic: PeriodicFiling[]): string[] {
  return (["annual", "half", "quarter"] as const)
    .map((k) => latestOf(periodic, k)?.rcpNo)
    .filter((r): r is string => Boolean(r));
}

function monthsBetween(fromYm: string, toYm: string): number {
  const [fy, fm] = fromYm.split("-").map(Number);
  const [ty, tm] = toYm.split("-").map(Number);
  return ty * 12 + tm - (fy * 12 + fm);
}

/** 기간 말이 속한 사업연도 (결산월 fyeMonth) */
function fiscalYearOf(periodEnd: string, fyeMonth: number): number {
  const [y, m] = periodEnd.split("-").map(Number);
  return m <= fyeMonth ? y : y + 1;
}

interface ReportRef {
  filing: PeriodicFiling;
  reprtCode: string;
  /** DART bsns_year 후보 (결산월이 12월이 아니면 둘 중 하나) */
  years: string[];
  fiscalYear: number;
  months: number;
}

function refOf(p: PeriodicFiling, fyeMonth: number): ReportRef {
  const fy = fiscalYearOf(p.periodEnd, fyeMonth);
  const fyStart = `${fy - 1}-${String(fyeMonth).padStart(2, "0")}`;
  const months = p.kind === "annual" ? 12 : monthsBetween(fyStart, p.periodEnd);
  const reprtCode =
    p.kind === "annual" ? REPRT.annual : p.kind === "half" ? REPRT.half : months <= 3 ? REPRT.q1 : REPRT.q3;
  const py = Number(p.periodEnd.slice(0, 4));
  return { filing: p, reprtCode, years: [...new Set([String(fy), String(py)])], fiscalYear: fy, months };
}

/** 연결·별도 전체 재무제표. bsns_year 후보를 차례로 시도. */
async function fetchStatements(
  corpCode: string,
  apiKey: string,
  ref: ReportRef,
): Promise<{ con: AcntRow[] | null; sep: AcntRow[]; bsnsYear: string } | null> {
  for (const y of ref.years) {
    const [con, sep] = await Promise.all(
      (["CFS", "OFS"] as const).map((fs) =>
        dartJson<AcntRow>(
          "fnlttSinglAcntAll.json",
          { corp_code: corpCode, bsns_year: y, reprt_code: ref.reprtCode, fs_div: fs },
          apiKey,
        ).then((d) => d.list ?? []),
      ),
    );
    if (sep.length || con.length) return { con: con.length ? con : null, sep: sep.length ? sep : con, bsnsYear: y };
  }
  return null;
}

interface AuditRow {
  bsns_year?: string;
  adtor?: string;
  adt_opinion?: string;
  emphs_matter?: string;
  adt_reprt_spcmnt_matter?: string;
}

async function fetchAudit(corpCode: string, apiKey: string, ref: ReportRef, bsnsYear: string): Promise<AuditOpinion | null> {
  const d = await dartJson<AuditRow>(
    "accnutAdtorNmNdAdtOpinion.json",
    { corp_code: corpCode, bsns_year: bsnsYear, reprt_code: ref.reprtCode },
    apiKey,
  );
  const rows = d.list ?? [];
  // "제53기(당기)" / "제10기 반기(당기)" — 당기 행
  const row = rows.find((r) => /당기|당반기/.test(r.bsns_year ?? "")) ?? rows[0];
  if (!row) return null;
  return {
    opinion: (row.adt_opinion ?? "").trim(),
    emphasis: [row.emphs_matter, row.adt_reprt_spcmnt_matter].filter((x) => x && x.trim() !== "-").join(" ") || null,
    auditor: row.adtor?.trim() || null,
    reportName: ref.filing.title,
    rcpNo: ref.filing.rcpNo,
  };
}

interface StockTotRow {
  se?: string;
  istc_totqy?: string;
  tesstk_co?: string;
}
interface HolderRow {
  nm?: string;
  relate?: string;
  stock_knd?: string;
  trmend_posesn_stock_co?: string;
}

async function fetchShares(
  corpCode: string,
  apiKey: string,
  ref: ReportRef,
  bsnsYear: string,
): Promise<FinancialSnapshot["shares"]> {
  const p = { corp_code: corpCode, bsns_year: bsnsYear, reprt_code: ref.reprtCode };
  const [tot, holders] = await Promise.all([
    dartJson<StockTotRow>("stockTotqySttus.json", p, apiKey).then((d) => d.list ?? []),
    dartJson<HolderRow>("hyslrSttus.json", p, apiKey).then((d) => d.list ?? []),
  ]);
  const common = tot.find((r) => /보통/.test(r.se ?? "")) ?? tot.find((r) => /합계/.test(r.se ?? ""));
  const isCommon = (r: HolderRow) => /보통|의결권\s*있는/.test(r.stock_knd ?? "");
  const isTotal = (r: HolderRow) => /^(계|합계|소계)$/.test((r.nm ?? "").trim()) || /^(계|합계)$/.test((r.relate ?? "").trim());
  const commons = holders.filter(isCommon);
  const totalRow = commons.find(isTotal);
  const majorHolders = totalRow
    ? amount(totalRow.trmend_posesn_stock_co)
    : commons.length
      ? commons.filter((r) => !isTotal(r)).reduce((s, r) => s + (amount(r.trmend_posesn_stock_co) ?? 0), 0)
      : null;
  return {
    issued: amount(common?.istc_totqy),
    treasury: amount(common?.tesstk_co),
    majorHolders,
    reportName: ref.filing.title,
  };
}

/**
 * 정기보고서 재무 스냅샷. 각 조회가 실패해도 나머지는 채우고 errors 에 남긴다.
 * 최근 사업보고서(3개년), 최근 반기, 그보다 새 분기보고서를 읽는다.
 */
export async function fetchFinancialSnapshot(
  corpCode: string,
  apiKey: string,
  periodic: PeriodicFiling[],
): Promise<FinancialSnapshot> {
  const errors: string[] = [];
  const annualF = latestOf(periodic, "annual");
  const halfF = latestOf(periodic, "half");
  const quarterF = latestOf(periodic, "quarter");
  const fyeMonth = annualF ? Number(annualF.periodEnd.slice(5, 7)) : 12;
  const annualRef = annualF ? refOf(annualF, fyeMonth) : null;
  const halfRef = halfF ? refOf(halfF, fyeMonth) : null;
  const quarterRef = quarterF && (!halfF || quarterF.periodEnd > halfF.periodEnd) ? refOf(quarterF, fyeMonth) : null;
  if (!annualF) errors.push("최근 사업보고서를 찾지 못했습니다");

  const safe = <T,>(label: string, p: Promise<T>): Promise<T | null> =>
    p.catch((e) => {
      errors.push(`${label}: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    });

  const [annualSt, halfSt, quarterSt] = await Promise.all([
    annualRef ? safe("사업보고서 재무", fetchStatements(corpCode, apiKey, annualRef)) : null,
    halfRef ? safe("반기보고서 재무", fetchStatements(corpCode, apiKey, halfRef)) : null,
    quarterRef ? safe("분기보고서 재무", fetchStatements(corpCode, apiKey, quarterRef)) : null,
  ]);

  const latestRef = quarterRef ?? (halfRef && annualRef && halfRef.filing.periodEnd > annualRef.filing.periodEnd ? halfRef : annualRef ?? halfRef);
  const latestYear = latestRef === quarterRef ? quarterSt?.bsnsYear : latestRef === halfRef ? halfSt?.bsnsYear : annualSt?.bsnsYear;
  const [auditAnnual, auditHalf, shares] = await Promise.all([
    annualRef && annualSt ? safe("감사의견", fetchAudit(corpCode, apiKey, annualRef, annualSt.bsnsYear)) : null,
    halfRef && halfSt ? safe("반기 검토의견", fetchAudit(corpCode, apiKey, halfRef, halfSt.bsnsYear)) : null,
    latestRef && latestYear ? safe("주식총수·최대주주", fetchShares(corpCode, apiKey, latestRef, latestYear)) : null,
  ]);

  let annual: FinancialSnapshot["annual"] = null;
  if (annualRef && annualSt) {
    const cols: Col[] = ["thstrm", "frmtrm", "bfefrmtrm"];
    const years: FinYear[] = cols
      .map((c, i) => ({ year: annualRef.fiscalYear - i, ...figures(annualSt.con, annualSt.sep, c, false) }))
      .filter((y) => Object.entries(y).some(([k, v]) => k !== "year" && v !== null));
    annual = { reportName: annualRef.filing.title, rcpNo: annualRef.filing.rcpNo, periodEnd: annualRef.filing.periodEnd, years };
  } else if (annualRef) errors.push("사업보고서 재무제표가 비어 있습니다");

  const interimOf = (ref: ReportRef | null, st: Awaited<ReturnType<typeof fetchStatements>> | null): FinInterim | null =>
    ref && st
      ? {
          kind: ref.filing.kind === "half" ? "half" : "quarter",
          periodEnd: ref.filing.periodEnd,
          months: ref.months,
          fiscalYear: ref.fiscalYear,
          reportName: ref.filing.title,
          rcpNo: ref.filing.rcpNo,
          ...figures(st.con, st.sep, "thstrm", true),
        }
      : null;
  const half = interimOf(halfRef, halfSt);
  const quarter = interimOf(quarterRef, quarterSt);

  return {
    fetchedAt: new Date().toISOString(),
    corpCode,
    consolidated: Boolean(annualSt?.con ?? halfSt?.con),
    annual,
    half,
    latestInterim: quarter ?? half,
    auditAnnual,
    auditHalf,
    shares,
    errors,
  };
}

// ──────────────────────────────────────────────
// 시세 (네이버)
// ──────────────────────────────────────────────

const NAVER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
  Accept: "application/json",
  Referer: "https://m.stock.naver.com/",
};

async function naverJson<T>(url: string, timeoutMs = 6000): Promise<T> {
  const res = await fetch(url, { headers: NAVER_HEADERS, cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

const num = (v: unknown): number | null => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") return amount(v);
  return null;
};

/** "1,037조 7,145억" · "350억" → 원 */
export function parseKoreanWon(s: string | undefined): number | null {
  if (!s) return null;
  const t = s.replace(/,/g, "").replace(/\s+/g, "");
  const jo = t.match(/(\d+(?:\.\d+)?)조/);
  const eok = t.match(/(\d+(?:\.\d+)?)억/);
  if (!jo && !eok) return null;
  return (jo ? Number(jo[1]) * 1e12 : 0) + (eok ? Number(eok[1]) * 1e8 : 0);
}

/** 일봉 (오름차순). 차트 API → 실패하면 일별 시세 목록 */
async function fetchDailyBars(ticker: string, days: number): Promise<DailyBar[]> {
  const end = kstYmd(0);
  const start = kstYmd(days);
  try {
    const rows = await naverJson<Array<{ localDate?: string; closePrice?: number; accumulatedTradingVolume?: number }>>(
      `https://api.stock.naver.com/chart/domestic/item/${ticker}/day?startDateTime=${start}0000&endDateTime=${end}2359`,
    );
    const bars = rows
      .map((r) => ({ date: r.localDate ? isoOf(r.localDate) : "", close: num(r.closePrice) ?? NaN, volume: num(r.accumulatedTradingVolume) ?? 0 }))
      .filter((b) => b.date && Number.isFinite(b.close) && b.close > 0);
    if (bars.length) return bars.sort((a, b) => (a.date < b.date ? -1 : 1));
  } catch {
    // 아래로
  }
  const out: DailyBar[] = [];
  const startIso = isoOf(start);
  for (let page = 1; page <= 5; page++) {
    const rows = await naverJson<Array<{ localTradedAt?: string; closePrice?: string; accumulatedTradingVolume?: number | string }>>(
      `https://m.stock.naver.com/api/stock/${ticker}/price?pageSize=60&page=${page}`,
    );
    for (const r of rows) {
      const close = num(r.closePrice);
      if (r.localTradedAt && close) out.push({ date: r.localTradedAt.slice(0, 10), close, volume: num(r.accumulatedTradingVolume) ?? 0 });
    }
    if (rows.length < 60 || (out.length && out[out.length - 1].date < startIso)) break;
  }
  return out.filter((b) => b.date >= startIso).sort((a, b) => (a.date < b.date ? -1 : 1));
}

export interface NaverBasic {
  market: "KOSPI" | "KOSDAQ" | null;
  price: number | null;
}

async function fetchBasic(ticker: string): Promise<NaverBasic> {
  const d = await naverJson<{ closePrice?: string; stockExchangeType?: { code?: string; name?: string }; stockExchangeName?: string }>(
    `https://m.stock.naver.com/api/stock/${ticker}/basic`,
  );
  const ex = `${d.stockExchangeType?.name ?? ""} ${d.stockExchangeName ?? ""} ${d.stockExchangeType?.code ?? ""}`;
  const market = /KOSDAQ|KQ/.test(ex) ? "KOSDAQ" : /KOSPI|KS/.test(ex) ? "KOSPI" : null;
  return { market, price: num(d.closePrice) };
}

async function fetchMarketCap(ticker: string): Promise<number | null> {
  const d = await naverJson<{ totalInfos?: Array<{ code?: string; value?: string }> }>(
    `https://m.stock.naver.com/api/stock/${ticker}/integration`,
  );
  return parseKoreanWon(d.totalInfos?.find((x) => x.code === "marketValue")?.value);
}

/** 일봉 13개월 + 현재 시총 → 상장주식수 */
export async function fetchMarketData(ticker: string): Promise<{ data: MarketData; basic: NaverBasic | null }> {
  const [bars, cap, basic] = await Promise.all([
    fetchDailyBars(ticker, 400),
    fetchMarketCap(ticker).catch(() => null),
    fetchBasic(ticker).catch(() => null),
  ]);
  if (bars.length === 0) throw new Error("일봉을 받지 못했습니다");
  const last = bars[bars.length - 1];
  const price = basic?.price ?? last.close;
  const listedShares = cap && price ? Math.round(cap / price) : null;
  return {
    data: { bars, listedShares, marketCap: cap ?? (listedShares ? listedShares * last.close : null), asOf: last.date },
    basic,
  };
}

// ──────────────────────────────────────────────
// 거래소 공시 본문 (네이버) — 불성실공시 벌점, 실적·감사 공시
// ──────────────────────────────────────────────

interface NaverDisclosure {
  disclosureId?: number;
  title?: string;
  datetime?: string;
}

/** 네이버 공시 목록 (최신순). oldest 보다 옛 공시가 나올 때까지 최대 3페이지. */
async function naverDisclosureList(ticker: string, oldest: string): Promise<NaverDisclosure[]> {
  const out: NaverDisclosure[] = [];
  for (let page = 1; page <= 3; page++) {
    const rows = await naverJson<NaverDisclosure[]>(
      `https://m.stock.naver.com/api/stock/${ticker}/disclosure?pageSize=100&page=${page}`,
    );
    if (!Array.isArray(rows) || rows.length === 0) break;
    out.push(...rows);
    const last = rows[rows.length - 1].datetime?.slice(0, 10) ?? "";
    if (rows.length < 100 || last < oldest) break;
  }
  return out;
}

/** 제목 비교용: 앞의 [기재정정]·(정정)·회사명, 공백 제거 */
const titleCore = (t: string) =>
  t
    .replace(/^\s*(\[[^\]]*\]|\(정정\))\s*/g, "")
    .replace(/\s+/g, "")
    .replace(/[ㆍ·]/g, "");

const dayDiff = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;

/** DART 거래소 공시 ↔ 네이버 공시 (같은 날 ±1일, 제목 포함) */
function matchNaver(list: NaverDisclosure[], f: KrxFiling): NaverDisclosure | undefined {
  const core = titleCore(f.title);
  const corrected = /정정/.test(f.title);
  const cands = list.filter((d) => {
    const day = d.datetime?.slice(0, 10) ?? "";
    return day && dayDiff(day, f.date) <= 1 && titleCore(d.title ?? "").includes(core);
  });
  // 같은 날 원본과 정정본이 함께 있으면 정정 여부를 맞춘다
  return cands.find((d) => /정정/.test(d.title ?? "") === corrected) ?? cands[0];
}

async function naverDisclosureText(ticker: string, id: number): Promise<string> {
  const d = await naverJson<{ disclosure?: { contents?: string } }>(
    `https://m.stock.naver.com/api/stock/${ticker}/disclosure/${id}`,
  );
  return htmlToText(d.disclosure?.contents ?? "");
}

/** 본문: 네이버 → (없으면) DART 원문을 짧게 시도 */
async function filingText(ticker: string, list: NaverDisclosure[], f: KrxFiling): Promise<string | null> {
  const hit = matchNaver(list, f);
  if (hit?.disclosureId) {
    try {
      const t = await naverDisclosureText(ticker, hit.disclosureId);
      if (t.length > 50) return t;
    } catch {
      // 아래로
    }
  }
  if (!f.rcpNo) return null;
  try {
    return await fetchDisclosureBodyText(f.rcpNo, { budget: { deadline: Date.now() + 6000, timeoutMs: 4000, attempts: 1 } });
  } catch {
    return null;
  }
}

const PENALTY_TITLE = /불성실공시법인\s*지정(?!\s*예고)/;

function isPenaltyFiling(f: KrxFiling): boolean {
  return PENALTY_TITLE.test(f.title) && !/미지정|유예|취소/.test(f.title);
}

/** 정기보고서 전에 재무를 알려 주는 공시 (최근 400일, 최신 6건) */
export function resultFilings(krx: KrxFiling[]): KrxFiling[] {
  const cutoff = new Date(Date.now() + 9 * 3600_000 - 400 * 86_400_000).toISOString().slice(0, 10);
  return krx
    .filter((f) => f.date >= cutoff && RESULT_TITLE.test(f.title))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
    .slice(0, 6);
}

/**
 * 거래소 공시 본문을 읽는다.
 *  - 불성실공시법인지정: "최근 1년간 부과벌점" → f.penalty1y (최근 1년, 최대 3건)
 *  - withResults 이면 실적·감사 공시(잠정실적, 손익구조 변동, 감사보고서 제출)를 읽어 돌려준다
 */
export async function readKrxFilings(
  ticker: string,
  krx: KrxFiling[],
  opts: { withResults: boolean },
): Promise<{ results: ResultDisclosure[]; unread: KrxFiling[] }> {
  const yearAgo = new Date(Date.now() + 9 * 3600_000 - 365 * 86_400_000).toISOString().slice(0, 10);
  const penalties = krx.filter((f) => isPenaltyFiling(f) && f.date >= yearAgo).slice(0, 3);
  const results = opts.withResults ? resultFilings(krx) : [];
  if (penalties.length === 0 && results.length === 0) return { results: [], unread: [] };
  const oldest = [...penalties, ...results].map((f) => f.date).sort()[0];
  const list = await naverDisclosureList(ticker, oldest).catch(() => [] as NaverDisclosure[]);

  const unread: KrxFiling[] = [];
  const [, parsed] = await Promise.all([
    Promise.all(
      penalties.map(async (f) => {
        const text = await filingText(ticker, list, f);
        f.penalty1y = text ? parsePenalty1y(text) : null;
      }),
    ),
    Promise.all(
      results.map(async (f) => {
        const text = await filingText(ticker, list, f);
        if (!text) unread.push(f);
        // 양식을 모르는 공시는 null — 재무 판단에서 빠질 뿐이다
        return text ? parseResultDisclosure(text, { title: f.title, date: f.date, rcpNo: f.rcpNo }) : null;
      }),
    ),
  ]);
  for (const f of krx) if (isPenaltyFiling(f) && f.penalty1y === undefined) f.penalty1y = null;
  return { results: parsed.filter((d): d is ResultDisclosure => d !== null), unread };
}
