import { prisma } from "@/lib/prisma";
import { normalizeCompanyName } from "@/lib/underlyingExtract";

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

export type UnderlyingSource = "POSITION" | "NAVER" | "MANUAL" | "NONE";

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
