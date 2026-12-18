/**
 * 리스크 체크리스트 실행·저장.
 *
 * 대상은 기초자산 회사 하나다 (EB 는 교환대상 회사, CB·BW 는 발행회사 = 기초자산).
 * 상세를 열 때마다 돈다.
 * - 시세·거래소 공시(지정·벌점·실질심사 등): 매번 새로 받는다.
 * - 재무·감사의견: _FIN 행에 스냅샷을 두고, 새 근거 공시가 나왔을 때만 다시 받는다.
 *   근거 공시 = 최신 사업·반기·분기보고서 + 잠정실적·손익구조 30% 변동·감사보고서 제출
 *   (sourceKeys 에 접수번호를 둔다). 받다가 오류가 났으면 6시간 뒤 다시 시도한다.
 * 결과는 RiskCheckResult 에 검사마다 1행 (value = 수치·기준·근거 JSON). 새로 쓸 때 옛 행은 지운다.
 */
import { prisma } from "@/lib/prisma";
import { fetchCorpCodeIndex } from "@/lib/dartCorpCode";
import { isStockCode } from "@/lib/utils";
import {
  evaluateAll,
  type FinancialSnapshot,
  type GovernanceData,
  type KrxFiling,
  type Market,
  type MarketData,
  type PeriodicFiling,
  type RiskCheckOutcome,
  type RiskCheckValue,
} from "@/lib/delistingRules";
import {
  fetchFinancialSnapshot,
  fetchKrxFilings,
  fetchMarketData,
  fetchPeriodicFilings,
  kstToday,
  periodicSourceKeys,
  readKrxFilings,
  resultFilings,
} from "@/lib/riskData";

/** 재무 스냅샷 보관 행 (화면에는 안 보인다 — "_" 로 시작하는 checkId) */
export const FIN_CHECK_ID = "_FIN";

interface FinRow {
  ticker: string;
  corpCode: string;
  snapshot: FinancialSnapshot;
}

export interface RiskCheckRow {
  checkId: string;
  status: string;
  checkedAt: string;
  value: RiskCheckValue | null;
}

export interface RiskCheckRun {
  results: RiskCheckRow[];
  target: { ticker: string; name: string; market: Market; corpCode: string | null };
  financialFetchedAt: string | null;
  errors: string[];
}

/** 오류가 남은 스냅샷을 다시 받는 간격 */
const ERROR_RETRY_MS = 6 * 3600_000;

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function parseRiskValue(json: string | null): RiskCheckValue | null {
  if (!json) return null;
  try {
    const v = JSON.parse(json) as RiskCheckValue;
    return v && typeof v.summary === "string" ? v : null;
  } catch {
    return null;
  }
}

/**
 * 재무 스냅샷을 다시 받아야 하나.
 * 근거 공시(currentKeys) 중 스냅샷이 모르는 것이 있으면 = 새 보고서·잠정실적이 나왔으면.
 */
function financialStale(fin: FinRow | null, ticker: string, corpCode: string, currentKeys: string[]): boolean {
  if (!fin || fin.ticker !== ticker || fin.corpCode !== corpCode || !fin.snapshot.sourceKeys) return true;
  const known = new Set(fin.snapshot.sourceKeys);
  if (currentKeys.some((k) => !known.has(k))) return true;
  return fin.snapshot.errors.length > 0 && Date.now() - Date.parse(fin.snapshot.fetchedAt) > ERROR_RETRY_MS;
}

export async function runRiskCheck(
  positionId: string,
  opts: { forceFinancial?: boolean } = {},
): Promise<RiskCheckRun> {
  const position = await prisma.position.findUnique({
    where: { id: positionId },
    select: {
      underlyingTicker: true,
      underlyingCompanyName: true,
      underlyingMarket: true,
      mezzanineType: true,
      corpCode: true,
    },
  });
  if (!position) throw new Error("Not Found");
  const ticker = position.underlyingTicker.trim();
  if (!isStockCode(ticker)) throw new Error("기초자산 종목코드(6자리)가 없어 점검할 수 없습니다");

  const finRowDb = await prisma.riskCheckResult.findFirst({
    where: { positionId, checkId: FIN_CHECK_ID },
    orderBy: { checkedAt: "desc" },
    select: { value: true },
  });
  let fin: FinRow | null = null;
  try {
    fin = finRowDb?.value ? (JSON.parse(finRowDb.value) as FinRow) : null;
  } catch {
    fin = null;
  }

  const errors: string[] = [];
  const apiKey = process.env.DART_API_KEY;
  if (!apiKey) errors.push("DART_API_KEY 가 없어 재무·공시 항목을 확인하지 못했습니다");

  // 대상 회사 corp_code — EB 는 발행사가 아니라 교환대상(기초자산) 회사
  let corpCode: string | null = fin?.ticker === ticker ? fin.corpCode : null;
  if (!corpCode && position.mezzanineType !== "EB" && position.corpCode) corpCode = position.corpCode;
  if (!corpCode && apiKey) {
    const idx = await fetchCorpCodeIndex(apiKey);
    corpCode = idx.map?.get(ticker)?.corpCode ?? null;
    if (!corpCode) errors.push(`기초자산 ${ticker} 의 DART 고유번호를 찾지 못했습니다 (${idx.reason})`);
  }

  const [periodicR, krxR, marketR] = await Promise.allSettled([
    corpCode && apiKey ? fetchPeriodicFilings(corpCode, apiKey) : Promise.resolve(null),
    corpCode && apiKey ? fetchKrxFilings(corpCode, apiKey) : Promise.resolve(null),
    fetchMarketData(ticker),
  ]);
  const periodic: PeriodicFiling[] | null = periodicR.status === "fulfilled" ? periodicR.value : null;
  if (periodicR.status === "rejected") errors.push(`정기보고서 목록: ${errText(periodicR.reason)}`);
  const krx: KrxFiling[] | null = krxR.status === "fulfilled" ? krxR.value : null;
  if (krxR.status === "rejected") errors.push(`거래소 공시 목록: ${errText(krxR.reason)}`);
  let market: MarketData | null = null;
  let listedMarket: Market | null = null;
  if (marketR.status === "fulfilled") {
    market = marketR.value.data;
    listedMarket = marketR.value.basic?.market ?? null;
  } else errors.push(`시세: ${errText(marketR.reason)}`);

  // 재무: 새 근거 공시가 있을 때만 다시 받는다. 거래소 공시 본문(벌점·실적)도 이때 읽는다.
  const resultKrx = krx ? resultFilings(krx) : [];
  const currentKeys = periodic
    ? [...periodicSourceKeys(periodic), ...resultKrx.map((f) => f.rcpNo).filter((r): r is string => Boolean(r))]
    : [];
  const needFin = Boolean(
    corpCode && apiKey && periodic && (opts.forceFinancial || financialStale(fin, ticker, corpCode!, currentKeys)),
  );
  let refreshed = false;
  const prevSnapshot: FinancialSnapshot | null = fin && fin.ticker === ticker ? fin.snapshot : null;
  const [finR, krxRead] = await Promise.allSettled([
    needFin ? fetchFinancialSnapshot(corpCode!, apiKey!, periodic!) : Promise.resolve(null),
    krx ? readKrxFilings(ticker, krx, { withResults: needFin }) : Promise.resolve(null),
  ]);
  if (finR.status === "rejected") errors.push(`재무: ${errText(finR.reason)}`);
  else if (finR.value) {
    const snapshot = finR.value;
    const read = krxRead.status === "fulfilled" ? krxRead.value : null;
    if (read) {
      snapshot.disclosed = read.results;
      for (const f of read.unread) snapshot.errors.push(`${f.date} ${f.title} 본문을 읽지 못했습니다`);
    } else {
      // 거래소 공시를 못 읽었으면 전에 읽어 둔 실적 공시를 그대로 쓴다
      snapshot.disclosed = prevSnapshot?.disclosed ?? [];
      snapshot.errors.push("실적·감사 공시를 확인하지 못했습니다");
    }
    snapshot.sourceKeys = read ? currentKeys : periodicSourceKeys(periodic!);
    fin = { ticker, corpCode: corpCode!, snapshot };
    refreshed = true;
  }
  const snapshot = fin && (fin as FinRow).ticker === ticker ? (fin as FinRow).snapshot : null;
  if (snapshot?.errors.length) errors.push(...snapshot.errors.map((e) => `재무: ${e}`));

  // 시장 구분: 네이버의 실제 상장 시장 > 등록값
  const mkt: Market =
    listedMarket ?? (position.underlyingMarket === "KOSDAQ" ? "KOSDAQ" : "KOSPI");
  const governance: GovernanceData = { krx, periodic };
  const outcomes = evaluateAll({ financial: snapshot, market, governance }, { market: mkt, today: kstToday() });

  const now = new Date();
  const rows = outcomes.map((o) => toRow(o));
  const writes = [
    prisma.riskCheckResult.deleteMany({
      where: {
        positionId,
        checkId: { in: [...rows.map((r) => r.checkId), ...(refreshed ? [FIN_CHECK_ID] : [])] },
      },
    }),
    prisma.riskCheckResult.createMany({
      data: [
        ...rows.map((r) => ({ positionId, checkId: r.checkId, status: r.status, value: r.value, checkedAt: now })),
        ...(refreshed && fin ? [{ positionId, checkId: FIN_CHECK_ID, status: "NORMAL", value: JSON.stringify(fin), checkedAt: now }] : []),
      ],
    }),
  ];
  await prisma.$transaction(writes);

  return {
    results: rows.map((r) => ({
      checkId: r.checkId,
      status: r.status,
      checkedAt: now.toISOString(),
      value: parseRiskValue(r.value),
    })),
    target: { ticker, name: position.underlyingCompanyName, market: mkt, corpCode },
    financialFetchedAt: snapshot?.fetchedAt ?? null,
    errors,
  };
}

function toRow(o: RiskCheckOutcome): { checkId: string; status: string; value: string } {
  const value: RiskCheckValue = {
    summary: o.summary,
    ...(o.details?.length ? { details: o.details } : {}),
    ...(o.rule ? { rule: o.rule } : {}),
    ...(o.sources?.length ? { sources: o.sources } : {}),
    ...(o.asOf ? { asOf: o.asOf } : {}),
  };
  return { checkId: o.checkId, status: o.status, value: JSON.stringify(value) };
}
