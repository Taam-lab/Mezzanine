import { prisma } from "@/lib/prisma";
import { isinToStockCode, normalizeCompanyName } from "@/lib/underlyingExtract";

/**
 * 기초자산 회사명 → 종목코드.
 *
 * 찾는 순서는 싼 것부터다.
 *   1) underlying_lookups 캐시 (못 찾은 것도 source=NONE 으로 남겨 매번 다시 묻지 않는다)
 *   2) 이미 들고 있는 포지션의 기초자산 (이름이 같으면 그 종목코드가 맞다)
 *   3) 네이버 종목검색
 *
 * 네이버 결과는 이름이 정확히 같을 때만 받는다. "에스케이케미칼" 을 넣으면
 * SK디스커버리(006120)가 1순위로 나오는 식이라, 비슷한 이름을 그대로 믿으면
 * 엉뚱한 종목코드가 박힌다. 확신이 없으면 코드 없이 이름만 둔다.
 */

export type UnderlyingSource =
  /** 채권종목번호(ISIN)에서 발행사 종목코드를 뽑아 상장 여부까지 확인 */
  | "ISIN"
  /** 이미 들고 있는 포지션의 기초자산과 이름이 같음 */
  | "POSITION"
  /** 네이버 종목검색에서 이름이 정확히 일치 */
  | "NAVER"
  /** 사람이 직접 지정 (EB 교환대상 등) */
  | "MANUAL"
  /** 찾지 못함 */
  | "NONE";

/** 채권종목번호로 캐시에 넣을 때 쓰는 키. 회사명 키와 섞이지 않는다. */
export const isinKey = (isin: string) => `isin:${isin.trim().toUpperCase()}`;

export interface UnderlyingHit {
  ticker: string | null;
  market: string | null;
  source: UnderlyingSource;
}

const NAVER_SEARCH = "https://m.stock.naver.com/front-api/search/autoComplete";
const NAVER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
  Referer: "https://m.stock.naver.com/",
  Accept: "application/json, text/plain, */*",
};

/** 국내 상장만 받는다 (해외 종목은 기초자산이 될 일이 없다). */
const DOMESTIC = new Set(["KOSPI", "KOSDAQ", "KONEX"]);

interface NaverItem {
  code?: string;
  name?: string;
  typeCode?: string;
}

/**
 * 종목코드로 조회. ISIN 에서 뽑아낸 코드가 실재하는 상장 종목인지 확인하는 용도다
 * (비상장사가 발행한 채권이면 그런 코드가 없다).
 */
export async function lookupNaverByCode(
  code: string,
): Promise<{ ticker: string; market: string; name: string } | null> {
  const url = `${NAVER_SEARCH}?query=${encodeURIComponent(code)}&target=stock`;
  const res = await fetch(url, {
    headers: NAVER_HEADERS,
    cache: "no-store",
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`네이버 종목검색 HTTP ${res.status}`);
  const body = (await res.json()) as { result?: { items?: NaverItem[] } };
  for (const it of body.result?.items ?? []) {
    if (it.code === code && it.name && it.typeCode && DOMESTIC.has(it.typeCode)) {
      return { ticker: it.code, market: it.typeCode, name: it.name };
    }
  }
  return null;
}

/** 네이버 종목검색 — 이름이 정확히 일치하는 국내 상장 종목만 돌려준다. */
export async function searchNaverTicker(
  name: string,
): Promise<{ ticker: string; market: string; name: string } | null> {
  const url = `${NAVER_SEARCH}?query=${encodeURIComponent(name)}&target=stock`;
  const res = await fetch(url, {
    headers: NAVER_HEADERS,
    cache: "no-store",
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`네이버 종목검색 HTTP ${res.status}`);
  const body = (await res.json()) as { result?: { items?: NaverItem[] } };
  const want = normalizeCompanyName(name);
  for (const it of body.result?.items ?? []) {
    if (!it.code || !it.name || !it.typeCode) continue;
    if (!DOMESTIC.has(it.typeCode)) continue;
    if (normalizeCompanyName(it.name) !== want) continue;
    return { ticker: it.code, market: it.typeCode, name: it.name };
  }
  return null;
}

/**
 * 여러 회사명을 한 번에 푼다.
 *
 * 캐시와 보유 포지션으로는 넘긴 이름을 전부 풀고, 네이버는 아직 모르는 이름 중
 * `networkLimit` 개까지만 순서대로 간격을 두고 부른다 (한 번에 몰아치면 막히고,
 * 한 요청이 길어져 타임아웃 난다). 아직 못 물어본 개수는 `remaining` 으로 돌려준다.
 */
export async function resolveUnderlyings(
  names: string[],
  opts: { networkLimit?: number; delayMs?: number } = {},
): Promise<{
  hits: Map<string, UnderlyingHit>;
  looked: number;
  remaining: number;
  failed: string[];
}> {
  const { networkLimit = 40, delayMs = 150 } = opts;
  const hits = new Map<string, UnderlyingHit>();
  const failed: string[] = [];

  const wanted = new Map<string, string>(); // key → 원형 이름
  for (const n of names) {
    const key = normalizeCompanyName(n);
    if (key) wanted.set(key, n);
  }
  if (wanted.size === 0) return { hits, looked: 0, remaining: 0, failed };

  // 1) 캐시
  const cached = await prisma.underlyingLookup.findMany({
    where: { key: { in: [...wanted.keys()] } },
  });
  for (const c of cached) {
    hits.set(c.key, {
      ticker: c.ticker,
      market: c.market,
      source: c.source as UnderlyingSource,
    });
  }

  // 2) 보유 포지션 — 이름이 같으면 그 종목코드를 그대로 쓴다
  const todo = [...wanted.keys()].filter((k) => !hits.has(k));
  if (todo.length > 0) {
    const positions = await prisma.position.findMany({
      where: { isActive: true },
      select: { underlyingCompanyName: true, underlyingTicker: true, underlyingMarket: true },
    });
    const byName = new Map<string, { ticker: string; market: string }>();
    for (const p of positions) {
      const k = normalizeCompanyName(p.underlyingCompanyName);
      if (k && !byName.has(k)) {
        byName.set(k, { ticker: p.underlyingTicker, market: p.underlyingMarket });
      }
    }
    for (const k of todo) {
      const m = byName.get(k);
      if (m) hits.set(k, { ticker: m.ticker, market: m.market, source: "POSITION" });
    }
  }

  // 3) 네이버 — 이번 호출에서 물어볼 만큼만
  let looked = 0;
  const rest = [...wanted.keys()].filter((k) => !hits.has(k));
  const remaining = Math.max(0, rest.length - Math.max(0, networkLimit));
  if (networkLimit > 0) {
    for (const k of rest.slice(0, networkLimit)) {
      const name = wanted.get(k)!;
      try {
        const found = await searchNaverTicker(name);
        looked += 1;
        hits.set(
          k,
          found
            ? { ticker: found.ticker, market: found.market, source: "NAVER" }
            : { ticker: null, market: null, source: "NONE" },
        );
      } catch {
        // 조회 실패는 캐시하지 않는다 — 다음에 다시 시도할 수 있게.
        failed.push(name);
      }
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  // 새로 찾은 것만 캐시에 쓴다 (캐시에서 읽어온 건 그대로 둔다)
  const fresh = [...hits.entries()].filter(([k]) => !cached.some((c) => c.key === k));
  for (const [key, hit] of fresh) {
    await prisma.underlyingLookup.upsert({
      where: { key },
      create: {
        key,
        name: wanted.get(key) ?? key,
        ticker: hit.ticker,
        market: hit.market,
        source: hit.source,
      },
      update: { ticker: hit.ticker, market: hit.market, source: hit.source },
      select: { key: true },
    });
  }

  return { hits, looked, remaining, failed };
}

// ─── 보유종목 단위 해석 ─────────────────────────────────────────────────────

export interface HoldingRef {
  /** 명세부의 채권종목번호·주권코드 (ISIN) */
  isin: string | null;
  /** 종목명에서 뽑아낸 회사명 */
  name: string | null;
  /** CB | BW | EB | RCPS … (EB 는 교환대상이 발행사와 다를 수 있다) */
  mezzType: string | null;
}

export interface HoldingHit extends UnderlyingHit {
  /** 사람이 확인해 준 값인지 (EB 교환대상 확인 등) */
  confirmed: boolean;
  /** 찾아낸 회사의 현재 상장명. 상호가 바뀐 경우 명세부 표기와 다르다 (에스지이 → SG). */
  listedName: string | null;
}

/**
 * 보유종목의 기초자산을 푼다. 싼 것·정확한 것부터 본다.
 *
 *   1) 사람이 지정해 둔 값 (채권종목번호 기준) — 무조건 우선
 *   2) 채권종목번호(ISIN)에서 뽑은 발행사 종목코드, 상장 종목인지 확인까지
 *   3) 회사명 (캐시 → 보유 포지션 → 네이버)
 *
 * EB 는 2)로 찾아도 그건 **발행사**일 뿐이다. 교환대상이 다른 회사인 경우가 있어
 * (다솔1EB → 에르코스 보통주) confirmed=false 로 돌려주고, 화면이 "교환대상 확인
 * 필요" 를 띄운다. 1)로 지정하면 확인됨이 된다.
 */
export async function resolveHoldings(
  items: HoldingRef[],
  opts: { networkLimit?: number; delayMs?: number } = {},
): Promise<{
  hits: Map<string, HoldingHit>;
  byIsin: Map<string, HoldingHit>;
  looked: number;
  remaining: number;
  failed: string[];
}> {
  const { networkLimit = 40, delayMs = 120 } = opts;
  const failed: string[] = [];
  let looked = 0;
  let budget = Math.max(0, networkLimit);

  // ── 캐시 통째로 읽기 (행 수가 적어 한 번에 읽는 게 싸다) ──
  const cached = await prisma.underlyingLookup.findMany();
  const cache = new Map(cached.map((c) => [c.key, c]));
  const fresh = new Map<string, { name: string; ticker: string | null; market: string | null; source: UnderlyingSource }>();

  const put = (key: string, name: string, hit: UnderlyingHit) =>
    fresh.set(key, { name, ticker: hit.ticker, market: hit.market, source: hit.source });

  // ── ISIN 경로 ──
  const byIsin = new Map<string, HoldingHit>();
  // 기초자산 이름이 없는 줄(예금·REPO·미지급보수)은 종목이 아니므로 묻지 않는다.
  // 그 코드들(KR9999000008 등)로 조회해 봐야 헛돈다.
  const isins = [
    ...new Set(items.filter((i) => i.name).map((i) => i.isin).filter((v): v is string => !!v)),
  ];
  for (const isin of isins) {
    const key = isinKey(isin);
    const c = cache.get(key);
    if (c) {
      byIsin.set(isin, {
        ticker: c.ticker,
        market: c.market,
        source: c.source as UnderlyingSource,
        confirmed: c.source === "MANUAL",
        listedName: c.ticker ? c.name : null,
      });
      continue;
    }
    const code = isinToStockCode(isin);
    if (!code) continue;
    if (budget <= 0) continue;
    budget -= 1;
    try {
      const found = await lookupNaverByCode(code);
      looked += 1;
      const hit: UnderlyingHit = found
        ? { ticker: found.ticker, market: found.market, source: "ISIN" }
        : { ticker: null, market: null, source: "NONE" };
      byIsin.set(isin, { ...hit, confirmed: false, listedName: found?.name ?? null });
      put(key, found?.name ?? isin, hit);
    } catch {
      failed.push(isin);
    }
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
  }

  // ── 이름 경로 (ISIN 으로 못 푼 것만) ──
  const needName = items.filter((i) => i.name && !byIsin.get(i.isin ?? "")?.ticker);
  const wanted = new Map<string, string>();
  for (const i of needName) {
    const k = normalizeCompanyName(i.name as string);
    if (k) wanted.set(k, i.name as string);
  }
  const hits = new Map<string, HoldingHit>();
  for (const [k] of wanted) {
    const c = cache.get(k);
    if (c) {
      hits.set(k, {
        ticker: c.ticker,
        market: c.market,
        source: c.source as UnderlyingSource,
        confirmed: c.source === "MANUAL",
        listedName: c.ticker ? c.name : null,
      });
    }
  }

  const stillTodo = [...wanted.keys()].filter((k) => !hits.has(k));
  if (stillTodo.length > 0) {
    const positions = await prisma.position.findMany({
      where: { isActive: true },
      select: { underlyingCompanyName: true, underlyingTicker: true, underlyingMarket: true },
    });
    const byName = new Map<string, { ticker: string; market: string }>();
    for (const p of positions) {
      const k = normalizeCompanyName(p.underlyingCompanyName);
      if (k && !byName.has(k)) {
        byName.set(k, { ticker: p.underlyingTicker, market: p.underlyingMarket });
      }
    }
    for (const k of stillTodo) {
      const m = byName.get(k);
      if (!m) continue;
      const hit: UnderlyingHit = { ticker: m.ticker, market: m.market, source: "POSITION" };
      hits.set(k, { ...hit, confirmed: false, listedName: null });
      put(k, wanted.get(k) ?? k, hit);
    }
  }

  const rest = [...wanted.keys()].filter((k) => !hits.has(k));
  const remaining = Math.max(0, rest.length - budget);
  for (const k of rest.slice(0, budget)) {
    const name = wanted.get(k) as string;
    try {
      const found = await searchNaverTicker(name);
      looked += 1;
      const hit: UnderlyingHit = found
        ? { ticker: found.ticker, market: found.market, source: "NAVER" }
        : { ticker: null, market: null, source: "NONE" };
      hits.set(k, { ...hit, confirmed: false, listedName: found?.name ?? null });
      put(k, name, hit);
    } catch {
      failed.push(name);
    }
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
  }

  // 새로 찾은 것만 캐시에 쓴다.
  for (const [key, v] of fresh) {
    await prisma.underlyingLookup.upsert({
      where: { key },
      create: { key, name: v.name, ticker: v.ticker, market: v.market, source: v.source },
      update: { ticker: v.ticker, market: v.market, source: v.source },
      select: { key: true },
    });
  }

  return { hits, byIsin, looked, remaining, failed };
}

/** 한 보유종목의 결과를 고른다 — 지정값·ISIN 이 이름보다 앞선다. */
export function pickHit(
  item: HoldingRef,
  r: { hits: Map<string, HoldingHit>; byIsin: Map<string, HoldingHit> },
): HoldingHit | undefined {
  const viaIsin = item.isin ? r.byIsin.get(item.isin) : undefined;
  if (viaIsin?.confirmed) return viaIsin;
  if (viaIsin?.ticker) return viaIsin;
  const viaName = item.name ? r.hits.get(normalizeCompanyName(item.name)) : undefined;
  return viaName ?? viaIsin;
}
