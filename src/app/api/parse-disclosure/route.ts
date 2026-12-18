import { NextRequest, NextResponse } from "next/server";
import {
  fetchDecisionDocument,
  fetchDecisionDocumentOfficial,
  fetchDisclosureBodyText,
  type DecisionDocument,
} from "@/lib/dartScrape";
import { extractPutCall, type PutCallExtraction } from "@/lib/putCallExtract";
import {
  parseDecisionBody,
  companyNameFromStockKind,
  latinizedCompanyName,
  toIsoDate,
  type ParsedDecisionBody,
} from "@/lib/mezzDecisionParse";
import { searchNaverTicker } from "@/lib/underlyingResolve";
import { normalizeCompanyName } from "@/lib/underlyingExtract";
import { isStockCode } from "@/lib/utils";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;
/** 이 안에 응답한다 — 넘기면 Vercel 이 JSON 대신 타임아웃 화면을 돌려준다. */
const WORK_BUDGET_MS = 40_000;

/**
 * POST /api/parse-disclosure — DART 발행결정 공시 URL → 종목 등록 폼 값.
 *
 * 값을 얻는 길은 둘이다.
 *   1) OpenDART 정형 API (cvbdIsDecsn / bdwtIsDecsn / exbdIsDecsn)
 *   2) 공시 원문의 발행결정 표 — OpenDART 공시서류원본파일(document.xml).
 *      dart.fss.or.kr 뷰어 화면은 운영(Vercel)에서 막히므로 키가 없거나
 *      원본파일이 없을 때만, 짧은 시간 안에서 시도한다.
 *
 * 정형 API 는 조회 기간(bgn_de/end_de)이 "최초접수일" 기준이다. 정정공시를
 * 정정공시 접수일로 찾으면 "013 조회된 데이타가 없습니다" 가 난다 (최초 공시가
 * 9/11 이고 정정이 10/30 이면 10/30 ±3일에는 아무것도 없다). 정정신고 표지의
 * "정정대상 공시서류의 최초제출일"(또는 뷰어의 정정 이력)로 조회한다.
 *
 * 정정공시는 원문 표가 기준이다. 정형 API 가 같은 접수번호의 행을 주면 그 값을
 * 쓰고, 최초 공시 행만 주면 정정 전 값일 수 있으니 원문 표를 먼저 쓴다.
 * 어느 한쪽이 실패해도 다른 쪽으로 채운다.
 */

type MezzType = "CB" | "BW" | "EB";

interface ParsedDisclosure {
  assetName?: string;
  underlyingCompanyName?: string;
  underlyingTicker?: string;
  underlyingMarket?: "KOSPI" | "KOSDAQ";
  mezzanineType?: MezzType;
  issueDate?: string;
  maturityDate?: string;
  issueAmount?: number;
  couponRate?: number;
  ytm?: number;
  initialConversionPrice?: number;
  minConversionPrice?: number;
  conversionStartDate?: string;
  conversionEndDate?: string;
  putOptionRate?: number;
  putOptionStartDate?: string;
  putOptionEndDate?: string;
  putOptionSchedule?: string;
  callOptionRatio?: number;
  callOptionRate?: number;
  callOptionStartDate?: string;
  callOptionEndDate?: string;
  seriesNumber?: number;
  sourceDisclosureUrl?: string;
  corpCode?: string;
}

/** 폼에 채우려는 항목 — 못 채우면 failedFields 로 알린다. */
const TARGET_FIELDS: Array<keyof ParsedDisclosure> = [
  "assetName",
  "underlyingCompanyName",
  "underlyingTicker",
  "underlyingMarket",
  "mezzanineType",
  "seriesNumber",
  "issueAmount",
  "couponRate",
  "ytm",
  "issueDate",
  "maturityDate",
  "initialConversionPrice",
  "minConversionPrice",
  "conversionStartDate",
  "conversionEndDate",
  "putOptionStartDate",
  "putOptionEndDate",
  "putOptionRate",
  "callOptionStartDate",
  "callOptionEndDate",
  "callOptionRatio",
  "callOptionRate",
];

/** 사채 조건 — 정형 API 와 원문 표 양쪽에서 나오는 항목 */
type BondFields = Pick<
  ParsedDisclosure,
  | "seriesNumber"
  | "issueAmount"
  | "couponRate"
  | "ytm"
  | "issueDate"
  | "maturityDate"
  | "initialConversionPrice"
  | "minConversionPrice"
  | "conversionStartDate"
  | "conversionEndDate"
>;
const BOND_KEYS: Array<keyof BondFields> = [
  "seriesNumber",
  "issueAmount",
  "couponRate",
  "ytm",
  "issueDate",
  "maturityDate",
  "initialConversionPrice",
  "minConversionPrice",
  "conversionStartDate",
  "conversionEndDate",
];

const DART_BASE = "https://opendart.fss.or.kr/api";

function extractRcpNo(url: string): string | null {
  const m = url.match(/rcpNo=(\d{14})/i);
  return m ? m[1] : null;
}

function cleanCompanyName(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  return (
    raw
      .replace(/주식회사/g, "")
      .replace(/㈜|\(주\)/g, "")
      .replace(/\s+/g, " ")
      .trim() || undefined
  );
}

function toNumber(v: unknown): number | undefined {
  if (v === null || v === undefined || v === "-" || v === "") return undefined;
  const cleaned = String(v).replace(/,/g, "").replace(/[^\d.\-]/g, "");
  if (!cleaned || cleaned === "-" || cleaned === ".") return undefined;
  const n = parseFloat(cleaned);
  return Number.isFinite(n) ? n : undefined;
}

function corpClsToMarket(cls: string | undefined): "KOSPI" | "KOSDAQ" | undefined {
  if (cls === "Y") return "KOSPI";
  if (cls === "K") return "KOSDAQ";
  return undefined;
}

function marketFromNaver(typeCode: string | undefined): "KOSPI" | "KOSDAQ" | undefined {
  return typeCode === "KOSPI" || typeCode === "KOSDAQ" ? typeCode : undefined;
}

function shiftDate(yyyymmdd: string, days: number): string {
  const d = new Date(
    `${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6, 8)}T00:00:00Z`,
  );
  d.setUTCDate(d.getUTCDate() + days);
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
}

const isCorrectionTitle = (s: string | undefined) => !!s && /\[[^\]]*정정[^\]]*\]/.test(s);

/**
 * 공시 종류 판별 — 보고서명 기준
 * CB: 전환사채권 / BW: 신주인수권부사채권 / EB: 교환사채권
 */
function detectMezzanineType(reportNm: string | undefined): MezzType | null {
  if (!reportNm) return null;
  if (/전환사채/.test(reportNm)) return "CB";
  if (/신주인수권부사채/.test(reportNm)) return "BW";
  if (/교환사채/.test(reportNm)) return "EB";
  return null;
}

// ──────────────────────────────────────────────
// OpenDART
// ──────────────────────────────────────────────

interface DartListItem {
  corp_code?: string;
  corp_name?: string;
  stock_code?: string;
  corp_cls?: string;
  report_nm?: string;
  rcept_no?: string;
  rcept_dt?: string;
}

interface DartCompany {
  corp_code?: string;
  corp_name?: string;
  stock_name?: string;
  stock_code?: string;
  corp_cls?: string;
}

/** OpenDART 응답 status 를 사람이 읽을 이유로. 키는 담지 않는다. */
class DartApiError extends Error {
  constructor(
    public endpoint: string,
    public status: string,
    message: string,
  ) {
    super(`${endpoint}: ${status} ${message}`.trim());
  }
}

async function dartGet<T>(endpoint: string, params: Record<string, string>, apiKey: string): Promise<T> {
  const qs = new URLSearchParams({ crtfc_key: apiKey, ...params });
  const res = await fetch(`${DART_BASE}/${endpoint}?${qs.toString()}`, {
    signal: AbortSignal.timeout(8000),
    cache: "no-store",
  });
  if (!res.ok) throw new DartApiError(endpoint, `HTTP ${res.status}`, "");
  return (await res.json()) as T;
}

async function fetchCompany(corpCode: string, apiKey: string): Promise<DartCompany> {
  const data = await dartGet<DartCompany & { status?: string; message?: string }>(
    "company.json",
    { corp_code: corpCode },
    apiKey,
  );
  if (data.status && data.status !== "000") {
    throw new DartApiError("company.json", data.status, data.message ?? "");
  }
  return data;
}

async function fetchListPage(
  date: string,
  pageNo: number,
  pblntfTy: string,
  apiKey: string,
): Promise<{ list: DartListItem[]; totalPage: number }> {
  const params: Record<string, string> = {
    bgn_de: date,
    end_de: date,
    page_no: String(pageNo),
    page_count: "100",
  };
  if (pblntfTy) params.pblntf_ty = pblntfTy;
  const data = await dartGet<{ status?: string; message?: string; list?: DartListItem[]; total_page?: number }>(
    "list.json",
    params,
    apiKey,
  );
  if (data.status === "013") return { list: [], totalPage: 0 };
  if (data.status && data.status !== "000") {
    throw new DartApiError("list.json", data.status, data.message ?? "");
  }
  return { list: data.list ?? [], totalPage: data.total_page ?? 1 };
}

/**
 * 원문 화면을 못 읽었을 때만 쓰는 보조 경로.
 * list.json 은 rcept_no 단독 조회가 안 돼서 접수일의 목록을 훑는다.
 */
async function fetchDartList(rcpNo: string, apiKey: string): Promise<DartListItem | null> {
  const date = rcpNo.slice(0, 8);
  const firstBatch = await Promise.all(
    [1, 2, 3].map((p) => fetchListPage(date, p, "B", apiKey).catch(() => null)),
  );
  for (const page of firstBatch) {
    const found = page?.list.find((item) => item.rcept_no === rcpNo);
    if (found) return found;
  }
  const bMaxPage = Math.max(0, ...firstBatch.map((p) => p?.totalPage ?? 0));
  const secondBatch = await Promise.all([
    ...(bMaxPage > 3
      ? [4, 5].filter((p) => p <= bMaxPage).map((p) => fetchListPage(date, p, "B", apiKey).catch(() => null))
      : []),
    ...[1, 2, 3].map((p) => fetchListPage(date, p, "", apiKey).catch(() => null)),
  ]);
  for (const page of secondBatch) {
    const found = page?.list.find((item) => item.rcept_no === rcpNo);
    if (found) return found;
  }
  return null;
}

const ENDPOINTS: Record<MezzType, string> = {
  CB: "cvbdIsDecsn.json",
  BW: "bdwtIsDecsn.json",
  EB: "exbdIsDecsn.json",
};

/** 정형 API — bgn_de/end_de 는 최초접수일 기준. 013(없음)은 빈 배열. */
async function fetchStructuredDecision(
  type: MezzType,
  corpCode: string,
  bgnDe: string,
  endDe: string,
  apiKey: string,
): Promise<Array<Record<string, unknown>>> {
  const endpoint = ENDPOINTS[type];
  const data = await dartGet<{ status?: string; message?: string; list?: Array<Record<string, unknown>> }>(
    endpoint,
    { corp_code: corpCode, bgn_de: bgnDe, end_de: endDe },
    apiKey,
  );
  if (data.status === "013") return [];
  if (data.status && data.status !== "000") {
    throw new DartApiError(endpoint, data.status, data.message ?? "");
  }
  return data.list ?? [];
}

/**
 * 정형 API 행 고르기.
 * 실제로 읽은 공시(최신 정정본) → 요청한 공시 → 정정 이력 순으로 접수번호가 같은 행.
 * 없으면 회차가 같은 행이 하나뿐일 때만. 애매하면 고르지 않는다 (엉뚱한 사채 값이
 * 들어가는 것보다 비워 두는 편이 낫다).
 */
function pickDecisionRow(
  rows: Array<Record<string, unknown>>,
  wanted: string[],
  seriesNumber: number | undefined,
): Record<string, unknown> | null {
  for (const w of wanted) {
    const hit = rows.find((r) => r.rcept_no === w);
    if (hit) return hit;
  }
  if (seriesNumber !== undefined) {
    const same = rows.filter((r) => toNumber(r.bd_tm) === seriesNumber);
    if (same.length >= 1) {
      // 같은 회차의 정정 행이 여럿이면 가장 최근 접수
      return [...same].sort((a, b) => String(b.rcept_no).localeCompare(String(a.rcept_no)))[0];
    }
    return null;
  }
  return rows.length === 1 ? rows[0] : null;
}

/** 정형 API 한 행 → 사채 조건. (필드명은 OpenDART 개발가이드 기준) */
function mapDecisionRow(row: Record<string, unknown>, type: MezzType): BondFields & { targetStockKind?: string } {
  const get = (...keys: string[]): unknown => {
    for (const k of keys) {
      const v = row[k];
      if (v !== undefined && v !== null && v !== "" && v !== "-") return v;
    }
    return undefined;
  };
  const out: BondFields & { targetStockKind?: string } = {
    seriesNumber: toNumber(get("bd_tm")),
    issueAmount: toNumber(get("bd_fta")),
    couponRate: toNumber(get("bd_intr_ex")),
    ytm: toNumber(get("bd_intr_sf")),
    issueDate: toIsoDate(get("pymd") as string | undefined),
    maturityDate: toIsoDate(get("bd_mtd") as string | undefined),
    // CB cv_prc / BW·EB ex_prc
    initialConversionPrice: toNumber(get("cv_prc", "ex_prc")),
    // CB·BW 모두 act_mktprcfl_cvprc_lwtrsprc (EB 는 항목 없음)
    minConversionPrice: toNumber(get("act_mktprcfl_cvprc_lwtrsprc")),
    // CB cvrqpd_* / BW expd_* (권리행사기간) / EB exrqpd_*
    conversionStartDate: toIsoDate(get("cvrqpd_bgd", "expd_bgd", "exrqpd_bgd") as string | undefined),
    conversionEndDate: toIsoDate(get("cvrqpd_edd", "expd_edd", "exrqpd_edd") as string | undefined),
    targetStockKind: (get(type === "EB" ? "extg" : type === "BW" ? "nstk_isstk_knd" : "cvisstk_knd") as
      | string
      | undefined),
  };
  for (const k of Object.keys(out) as Array<keyof typeof out>) {
    if (out[k] === undefined) delete out[k];
  }
  return out;
}

function bodyToBond(b: ParsedDecisionBody): BondFields {
  const out: BondFields = {
    seriesNumber: b.seriesNumber,
    issueAmount: b.issueAmount,
    couponRate: b.couponRate,
    ytm: b.ytm,
    issueDate: b.paymentDate,
    maturityDate: b.maturityDate,
    initialConversionPrice: b.conversionPrice,
    minConversionPrice: b.minConversionPrice,
    conversionStartDate: b.conversionStartDate,
    conversionEndDate: b.conversionEndDate,
  };
  for (const k of Object.keys(out) as Array<keyof BondFields>) {
    if (out[k] === undefined) delete out[k];
  }
  return out;
}

/** 회사명 → 상장 종목. 등기 상호가 "에이치디…" 처럼 약자를 한글로 쓴 경우도 한 번 더 찾는다. */
async function resolveListedCompany(
  name: string,
): Promise<{ ticker: string; market: string; name: string } | null> {
  const tries = [name, latinizedCompanyName(name)].filter((s): s is string => !!s);
  for (const q of tries) {
    try {
      const hit = await searchNaverTicker(q);
      if (hit) return hit;
    } catch {
      // 네이버 실패는 다음 후보로
    }
  }
  return null;
}

// ──────────────────────────────────────────────
// Route handler
// ──────────────────────────────────────────────

export async function POST(req: NextRequest) {
  try {
    const { url } = (await req.json()) as { url: string };

    if (!url?.includes("dart.fss.or.kr")) {
      return NextResponse.json(
        { error: "DART 공시 URL을 입력해주세요. (https://dart.fss.or.kr/...)" },
        { status: 400 },
      );
    }

    const rcpNo = extractRcpNo(url);
    if (!rcpNo) {
      return NextResponse.json(
        { error: "URL에서 공시 번호(rcpNo)를 찾을 수 없습니다." },
        { status: 400 },
      );
    }

    const apiKey = process.env.DART_API_KEY;
    const notices: string[] = [];
    const deadline = Date.now() + WORK_BUDGET_MS;
    const timeLeft = () => deadline - Date.now();

    // 1단계: 공시 원문 (발행결정 표·정정 표지). 공식 API 원본파일 → 웹사이트 순.
    let doc: DecisionDocument | null = null;
    const docErrors: string[] = [];
    if (apiKey) {
      try {
        doc = await fetchDecisionDocumentOfficial(rcpNo, apiKey, Date.now() + 25_000);
      } catch (e) {
        docErrors.push(`공시원본파일: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (!doc && timeLeft() > 10_000) {
      try {
        // 운영에서는 막혀 있을 수 있다 — 한 번씩, 짧게.
        doc = await fetchDecisionDocument(rcpNo, {
          deadline: Date.now() + Math.min(12_000, timeLeft() - 8_000),
          timeoutMs: 6_000,
          attempts: 1,
        });
      } catch (e) {
        docErrors.push(`DART 웹사이트: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    const docError = docErrors.length ? docErrors.join(" / ") : undefined;

    // 2단계: 발행회사 (corp_code · 종목코드 · 시장)
    let corpCode = doc?.corpCode;
    let company: DartCompany | null = null;
    let listMeta: DartListItem | null = null;
    let companyError: string | undefined;
    if (apiKey) {
      if (corpCode) {
        try {
          company = await fetchCompany(corpCode, apiKey);
        } catch (e) {
          companyError = e instanceof Error ? e.message : String(e);
        }
      }
      if (!company && timeLeft() > 8_000) {
        try {
          listMeta = await fetchDartList(rcpNo, apiKey);
          corpCode = corpCode ?? listMeta?.corp_code;
        } catch (e) {
          companyError = companyError ?? (e instanceof Error ? e.message : String(e));
        }
      }
    }

    const reportTitle = doc?.title || doc?.requestedTitle || listMeta?.report_nm;
    const type = detectMezzanineType(reportTitle) ?? detectMezzanineType(doc?.decisionTitle);
    if (!type) {
      if (!doc && !listMeta) {
        return NextResponse.json(
          {
            error:
              `공시 ${rcpNo} 를 읽지 못했습니다.` +
              (docError ? ` 원문: ${docError}.` : "") +
              (companyError ? ` DART API: ${companyError}.` : apiKey ? "" : " DART_API_KEY 가 없습니다."),
          },
          { status: 502 },
        );
      }
      return NextResponse.json(
        { error: `메자닌(CB/BW/EB) 발행결정 공시가 아닙니다: "${reportTitle ?? rcpNo}"` },
        { status: 422 },
      );
    }

    if (doc && doc.usedRcpNo !== rcpNo) {
      const d = doc.usedRcpNo;
      notices.push(
        `정정 이력의 최신 본문(${d.slice(0, 4)}.${d.slice(4, 6)}.${d.slice(6, 8)} 접수, ${d})을 기준으로 채웠습니다.`,
      );
    }

    // 3단계: 원문 발행결정 표
    const body: ParsedDecisionBody = doc?.decisionHtml ? parseDecisionBody(doc.decisionHtml) : {};
    const bodyBond = bodyToBond(body);
    if (doc && !doc.decisionHtml) notices.push("원문에서 발행결정 표를 찾지 못했습니다.");
    if (!doc) notices.push(`원문을 읽지 못했습니다 (${(docError ?? "").slice(0, 80)}). 정형 API 값만 사용합니다.`);

    // 4단계: 정형 API — 최초접수일 기준으로 조회
    let apiRow: Record<string, unknown> | null = null;
    let apiStatus: string;
    if (!apiKey) {
      apiStatus = "DART_API_KEY 없음";
    } else if (!corpCode) {
      apiStatus = "corp_code 를 몰라 조회하지 않음";
    } else {
      const usedRcpNo = doc?.usedRcpNo ?? rcpNo;
      let bgn: string;
      let end: string;
      if (doc?.originalDateKnown) {
        bgn = shiftDate(doc.originalDate, -1);
        end = shiftDate(doc.originalDate, 1);
      } else if (doc || isCorrectionTitle(listMeta?.report_nm)) {
        // 최초 공시일을 모르는 정정공시: 1년 전까지 넓혀 보고 회차로 고른다.
        bgn = shiftDate(rcpNo.slice(0, 8), -365);
        end = shiftDate(rcpNo.slice(0, 8), 3);
      } else {
        bgn = shiftDate(rcpNo.slice(0, 8), -3);
        end = shiftDate(rcpNo.slice(0, 8), 3);
      }
      try {
        const rows = await fetchStructuredDecision(type, corpCode, bgn, end, apiKey);
        const wanted = [usedRcpNo, rcpNo, ...(doc?.familyRcpNos ?? []), doc?.originalRcpNo].filter(
          (s): s is string => !!s,
        );
        apiRow = pickDecisionRow(rows, wanted, body.seriesNumber);
        apiStatus = apiRow
          ? `${ENDPOINTS[type]} ${bgn}~${end} ${rows.length}건 중 ${String(apiRow.rcept_no)}`
          : `${ENDPOINTS[type]} ${bgn}~${end} ${rows.length}건, 이 사채에 맞는 행 없음`;
      } catch (e) {
        apiStatus = e instanceof Error ? e.message : String(e);
      }
    }
    const apiBond = apiRow ? mapDecisionRow(apiRow, type) : {};
    // 같은 접수번호의 행이면 정형 API 가 기준, 아니면(최초 공시 행 = 정정 전 값일 수 있음) 원문 표가 기준
    const apiIsExact = !!apiRow && apiRow.rcept_no === (doc?.usedRcpNo ?? rcpNo);

    // 5단계: 합치기
    const data: ParsedDisclosure = { mezzanineType: type };
    const fieldSources: Record<string, string> = {};
    const apiFirst = apiIsExact || !doc?.decisionHtml;
    const primary: Record<string, unknown> = apiFirst ? apiBond : bodyBond;
    const secondary: Record<string, unknown> = apiFirst ? bodyBond : apiBond;
    const pName = apiFirst ? "API" : "원문";
    const sName = apiFirst ? "원문" : "API";
    for (const k of BOND_KEYS) {
      const p = primary[k];
      const s = secondary[k];
      if (p !== undefined) {
        (data as Record<string, unknown>)[k] = p;
        fieldSources[k] = pName;
      } else if (s !== undefined) {
        (data as Record<string, unknown>)[k] = s;
        fieldSources[k] = sName;
      }
    }
    // EB 는 시가하락 리픽싱 항목이 서식에 없다 — 실무상 최초 교환가액이 곧 최저가.
    if (type === "EB" && data.minConversionPrice === undefined && data.initialConversionPrice !== undefined) {
      data.minConversionPrice = data.initialConversionPrice;
      fieldSources.minConversionPrice = "교환가액";
    }

    // 원문과 정형 API 가 다르면 알린다 (정정 반영 여부 확인용)
    if (doc?.decisionHtml && apiRow) {
      const diffs = BOND_KEYS.filter((k) => {
        const a = (apiBond as Record<string, unknown>)[k];
        const b = (bodyBond as Record<string, unknown>)[k];
        return a !== undefined && b !== undefined && a !== b;
      });
      if (diffs.length > 0) {
        notices.push(
          `정형 API 와 원문 값이 다른 항목: ${diffs.join(", ")} — ${apiIsExact ? "정형 API" : "원문(정정 반영)"} 값을 사용했습니다.`,
        );
      }
    }

    // 6단계: 발행회사 / 기초자산
    const issuerName =
      cleanCompanyName(company?.stock_name) ??
      cleanCompanyName(doc?.corpName) ??
      cleanCompanyName(listMeta?.corp_name) ??
      cleanCompanyName(company?.corp_name);
    const issuerStock = (company?.stock_code ?? listMeta?.stock_code ?? "").trim().toUpperCase();
    const issuerMarket = corpClsToMarket(company?.corp_cls ?? listMeta?.corp_cls);

    let underlyingName = issuerName;
    let underlyingTicker = isStockCode(issuerStock) ? issuerStock : undefined;
    let underlyingMarket = issuerMarket;

    if (type === "EB") {
      // 교환사채의 기초자산은 발행회사가 아니라 교환대상 주식이다 (LS전선 EB → 가온전선).
      const kind = body.targetStockKind ?? (apiBond as { targetStockKind?: string }).targetStockKind;
      const target = companyNameFromStockKind(kind);
      const isSelf =
        !target || (issuerName && normalizeCompanyName(target) === normalizeCompanyName(issuerName));
      if (!isSelf && target) {
        const hit = timeLeft() > 3_000 ? await resolveListedCompany(target) : null;
        underlyingName = hit?.name ?? target;
        underlyingTicker = hit && isStockCode(hit.ticker) ? hit.ticker : undefined;
        underlyingMarket = hit ? marketFromNaver(hit.market) : undefined;
        if (!hit) notices.push(`교환대상 "${target}" 의 종목코드를 찾지 못했습니다. 직접 입력해주세요.`);
      }
    }
    if (!underlyingTicker && underlyingName && (type !== "EB" || underlyingName === issuerName) && timeLeft() > 3_000) {
      // API 키가 없거나 기업정보 조회가 실패했을 때 — 회사명으로 한 번 더
      const hit = await resolveListedCompany(underlyingName);
      if (hit && isStockCode(hit.ticker)) {
        underlyingTicker = hit.ticker;
        underlyingMarket = underlyingMarket ?? marketFromNaver(hit.market);
        underlyingName = hit.name;
      }
    }
    if (underlyingName) data.underlyingCompanyName = underlyingName;
    if (underlyingTicker) data.underlyingTicker = underlyingTicker;
    if (underlyingMarket) data.underlyingMarket = underlyingMarket;

    if (issuerName) {
      data.assetName =
        data.seriesNumber !== undefined
          ? `${issuerName} ${data.seriesNumber}회차 ${type}`
          : `${issuerName} ${type}`;
    }

    // 7단계: 풋/콜 — 정형 API 에 없는 조항이라 원문에서
    let scrapeStatus: string | undefined;
    let extracted: PutCallExtraction | undefined;
    try {
      let bodyText = doc?.bodyText ?? "";
      if (bodyText.length <= 500 && timeLeft() > 8_000) {
        bodyText = await fetchDisclosureBodyText(rcpNo, {
          apiKey,
          budget: { deadline: deadline - 2_000, timeoutMs: 6_000, attempts: 1 },
        });
      }
      extracted = extractPutCall(bodyText);
      const merged: string[] = [];
      for (const [k, v] of Object.entries(extracted) as Array<[keyof PutCallExtraction, unknown]>) {
        if (v === undefined) continue;
        (data as Record<string, unknown>)[k] = v;
        if (k !== "putOptionSchedule") merged.push(k);
      }
      scrapeStatus = `본문 ${bodyText.length}자 → 풋/콜 ${merged.length}개 추출 (${merged.join(",") || "없음"})`;
    } catch (err) {
      scrapeStatus = `스크래핑 실패: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}`;
    }

    const hasBond = BOND_KEYS.some((k) => data[k] !== undefined);
    if (!hasBond) {
      return NextResponse.json(
        {
          error:
            `발행조건을 읽지 못했습니다. 정형 API: ${apiStatus}` +
            (docError ? ` / 원문: ${docError}` : doc && !doc.decisionHtml ? " / 원문에 발행결정 표 없음" : ""),
          _apiStatus: apiStatus,
        },
        { status: 502 },
      );
    }

    data.sourceDisclosureUrl =
      doc && doc.usedRcpNo !== rcpNo ? `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${doc.usedRcpNo}` : url;
    if (corpCode) data.corpCode = corpCode;

    const filled = TARGET_FIELDS.filter((k) => data[k] !== undefined);
    const unfilled = TARGET_FIELDS.filter((k) => data[k] === undefined);
    if (!apiRow && apiKey && corpCode) notices.push(`정형 API: ${apiStatus} — 원문 표로 채웠습니다.`);

    return NextResponse.json({
      data,
      autoFilledFields: filled,
      failedFields: unfilled,
      notices,
      _meta: {
        rcpNo,
        usedRcpNo: doc?.usedRcpNo ?? rcpNo,
        reportTitle,
        corpCode,
        issuerName,
        issuerStockCode: issuerStock || undefined,
        corpCls: company?.corp_cls ?? listMeta?.corp_cls,
        originalRcpNo: doc?.originalRcpNo,
        originalDate: doc?.originalDate,
        correctionHistory: doc?.familyRcpNos,
        documentSource: doc?.source,
        documentError: docError,
        companyError,
      },
      _apiStatus: apiStatus,
      _fieldSources: fieldSources,
      _rawDecision: apiRow,
      _bodyParsed: body,
      _scrapeStatus: scrapeStatus,
      _extractedPutCall: extracted,
    });
  } catch (err) {
    console.error("[parse-disclosure]", err);
    const detail = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: `파싱 중 오류가 발생했습니다: ${detail.slice(0, 300)}` },
      { status: 500 },
    );
  }
}
