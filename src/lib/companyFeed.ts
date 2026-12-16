import { isStockCode } from "@/lib/utils";
import { fetchDartDisclosuresByCorpCode } from "@/lib/dartDisclosures";

/**
 * 기업별 뉴스·공시 외부 조회 (Google News RSS, DART OpenAPI, 네이버 금융 폴백).
 *
 * 대시보드 피드(/api/dashboard/feed)와 종목 상세 피드(/api/positions/[id]/feed)가
 * 공유한다. DB 를 거치지 않는 실시간 조회라 페이지 서버 렌더 경로에서는 부르지 않고,
 * 화면이 뜬 뒤 클라이언트가 API 로 받아 간다.
 */

export interface FeedItem {
  title: string;
  url: string;
  date: string;
  isoDate: string;
  source?: string;
  ticker: string;
  companyName: string;
  /** DART 접수번호 — 공시 항목만. 중복 제거용. */
  rcpNo?: string;
}

// ─────────────────────────────────────────────
// 캐시: 티커·조회범위별 90초 in-memory (Naver / Google 서버 반복 히트 회피 + 재로딩 즉시 반환)
// ─────────────────────────────────────────────
interface CacheEntry<T> {
  ts: number;
  value: T;
}
const CACHE_TTL_MS = 90_000;
/**
 * 빈 결과는 짧게만 캐시한다.
 * 조회가 한 번 실패해 빈 배열이 들어가면 90초 동안 그 종목 칸이 통째로 비어 보였다
 * (실패와 "정말 공시가 없음" 이 구분되지 않는다). 짧게 두면 다음 새로고침에 다시 받는다.
 */
const EMPTY_CACHE_TTL_MS = 10_000;
const newsCache = new Map<string, CacheEntry<FeedItem[]>>();
const disclosureCache = new Map<string, CacheEntry<FeedItem[]>>();

function getCached<T>(map: Map<string, CacheEntry<T>>, key: string): T | null {
  const hit = map.get(key);
  if (!hit) return null;
  const ttl = Array.isArray(hit.value) && hit.value.length === 0 ? EMPTY_CACHE_TTL_MS : CACHE_TTL_MS;
  if (Date.now() - hit.ts > ttl) {
    map.delete(key);
    return null;
  }
  return hit.value;
}

function setCached<T>(map: Map<string, CacheEntry<T>>, key: string, value: T) {
  map.set(key, { ts: Date.now(), value });
}

// ─────────────────────────────────────────────
// HTTP fetch — 짧은 타임아웃, 인코딩 자동 감지
// ─────────────────────────────────────────────
const FEED_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml",
  "Accept-Language": "ko-KR,ko;q=0.9",
};

async function fetchText(url: string, timeout = 3500): Promise<string | null> {
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,application/xml",
      },
      signal: AbortSignal.timeout(timeout),
    });
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    const ct = res.headers.get("content-type") || "";
    const charsetMatch = ct.match(/charset=([\w\-]+)/i);
    let encoding = charsetMatch ? charsetMatch[1].toLowerCase() : "";
    if (!encoding) {
      const sniff = new TextDecoder("latin1").decode(buf.slice(0, 2048));
      const metaMatch =
        sniff.match(/<meta[^>]+charset=["']?([\w\-]+)/i) ??
        sniff.match(/encoding=["']([\w\-]+)/i);
      encoding = metaMatch ? metaMatch[1].toLowerCase() : "utf-8";
    }
    try {
      return new TextDecoder(encoding).decode(buf);
    } catch {
      return new TextDecoder("utf-8").decode(buf);
    }
  } catch {
    return null;
  }
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)));
}

/**
 * "2026.08.19 15:23" → ISO (KST 로 저장된 원본 그대로)
 * "Wed, 19 Aug 2026 15:23:00 GMT" → ISO (UTC → KST 로 변환)
 *
 * Google News pubDate가 GMT 로 오면 UTC 그대로 sort/display 하면 9시간 차이가 나서
 * 뉴스 시간이 이상하게 보인다. UTC epoch로 파싱 후 +9h shift 해서 KST 문자열 반환.
 */
function toIsoLoose(display: string): string {
  const kr = display.match(/(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?/);
  if (kr) {
    const [, y, mo, d, h, mi] = kr;
    const pad = (v: string) => v.padStart(2, "0");
    return `${y}-${pad(mo)}-${pad(d)}${h ? `T${pad(h)}:${mi}` : ""}`;
  }
  const t = Date.parse(display);
  if (!Number.isNaN(t)) {
    const kst = new Date(t + 9 * 3600_000);
    return kst.toISOString().slice(0, 16); // YYYY-MM-DDTHH:mm (KST wall clock)
  }
  return display;
}

/** ISO 문자열이 오늘/어제인지에 따라 "N분 전" / "N시간 전" / "M/D HH:mm" 로 표시.
 * KST 기준으로 계산 (isoDate는 KST wall-clock 저장).
 */
function formatDisplayFromIso(iso: string): string {
  const m = iso.match(/(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/);
  if (!m) return iso;
  const [, y, mo, d, h, mi] = m;
  return h ? `${y}.${mo}.${d} ${h}:${mi}` : `${y}.${mo}.${d}`;
}

// ─────────────────────────────────────────────
// 뉴스: Google News RSS (UTF-8, XML — 인코딩 안전, 안정적)
// ─────────────────────────────────────────────
export async function fetchGoogleNews(
  ticker: string,
  companyName: string,
  limit = 8,
): Promise<FeedItem[]> {
  const cacheKey = `news:${ticker}:${limit}`;
  const hit = getCached(newsCache, cacheKey);
  if (hit) return hit;

  // 회사명 + 종목코드 + 주식 키워드로 노이즈 감소
  const q = encodeURIComponent(`${companyName} 주식`);
  const url = `https://news.google.com/rss/search?q=${q}&hl=ko&gl=KR&ceid=KR:ko`;
  const xml = await fetchText(url, 4000);
  if (!xml) {
    setCached(newsCache, cacheKey, []);
    return [];
  }

  const items: FeedItem[] = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/g;
  let m: RegExpExecArray | null;
  while ((m = itemRe.exec(xml)) !== null && items.length < limit) {
    const inner = m[1];
    const titleMatch = inner.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/);
    const linkMatch = inner.match(/<link>([\s\S]*?)<\/link>/);
    const pubMatch = inner.match(/<pubDate>([\s\S]*?)<\/pubDate>/);
    const sourceMatch = inner.match(/<source[^>]*>([\s\S]*?)<\/source>/);
    if (!titleMatch || !linkMatch) continue;

    const rawTitle = decodeHtmlEntities(titleMatch[1].trim());
    // Google News 제목은 "제목 - 언론사" 형식 — 언론사 분리
    let title = rawTitle;
    let source = sourceMatch ? decodeHtmlEntities(sourceMatch[1].trim()) : undefined;
    const sep = rawTitle.lastIndexOf(" - ");
    if (sep !== -1 && !source) {
      title = rawTitle.slice(0, sep).trim();
      source = rawTitle.slice(sep + 3).trim();
    } else if (sep !== -1) {
      title = rawTitle.slice(0, sep).trim();
    }

    const link = linkMatch[1].trim();
    const iso = pubMatch ? toIsoLoose(pubMatch[1].trim()) : "";
    items.push({
      title,
      url: link,
      date: formatDisplayFromIso(iso) || pubMatch?.[1] || "",
      isoDate: iso,
      source,
      ticker,
      companyName,
    });
  }

  setCached(newsCache, cacheKey, items);
  return items;
}

// ─────────────────────────────────────────────
// 공시: DART OpenAPI 우선 (corp_code 필요), 없으면 Naver 폴백
// ─────────────────────────────────────────────

/**
 * 기업 공시 목록 (최신순). DART list.json 우선, corpCode 가 없거나 DART 가 빈 결과면
 * 네이버 금융 공시 목록 1페이지로 폴백. corpCode 는 호출측이 미리 조회해 넘긴다.
 *
 * days: DART 조회 기간 (네이버 폴백은 기간 지정 없이 최근 1페이지).
 * limit: 최대 건수.
 */
export async function fetchCompanyDisclosures(
  ticker: string,
  companyName: string,
  corpCode: string | null,
  { days = 30, limit = 12 }: { days?: number; limit?: number } = {},
): Promise<FeedItem[]> {
  const cacheKey = `disc:${ticker}:${days}:${limit}`;
  const hit = getCached(disclosureCache, cacheKey);
  if (hit) return hit;

  const apiKey = process.env.DART_API_KEY;
  if (apiKey && corpCode) {
    // 공식 API 는 서버에서 안정적으로 되는 유일한 길이다. 결과가 비어 있어도
    // 그대로 믿는다 — 여기서 또 웹사이트 검색까지 때리면 공시가 없는 종목마다
    // 5초씩 더 쓰고, 그 합이 라우트 제한시간을 넘긴다.
    const dart = await fetchDartDisclosuresByCorpCode(corpCode, apiKey, days);
    const items: FeedItem[] = dart.slice(0, limit).map((d) => ({
      title: d.title,
      url: d.url,
      date: d.date,
      isoDate: d.isoDate,
      ticker,
      companyName,
      rcpNo: d.rcpNo,
    }));
    setCached(disclosureCache, cacheKey, items);
    return items;
  }

  // corp_code 를 아직 모르는 종목은 네이버 공시로 간다.
  //
  // 거쳐 온 길이 둘 있었는데 서버에서는 둘 다 안 됐다.
  //   - finance.naver.com 의 공시 목록: 410 Gone (없어진 페이지)
  //   - dart.fss.or.kr 웹사이트 검색: 데이터센터에서 막힌다
  // 네이버 종목 API 는 시세에 이미 쓰고 있어 운영에서 되는 게 확인된 길이다.
  // 다만 DART 접수번호가 없어 개별 공시로 바로 링크할 수는 없다 — corp_code 를
  // 확보하면(dartCorpCode.ts) 위의 공식 API 로 올라가 정확한 링크가 붙는다.
  const items = await fetchNaverDisclosures(ticker, companyName, { days, limit });
  setCached(disclosureCache, cacheKey, items);
  return items;
}

/**
 * 네이버 종목 공시 목록.
 *
 * 인증이 필요 없고, 종목코드만 있으면 된다. 네이버 종목 API 는 시세 조회에 이미
 * 쓰고 있어 운영 서버에서 되는 것이 확인된 길이다.
 *
 * 한계: 응답에 DART 접수번호가 없어 개별 공시로 바로 링크하지 못한다.
 * 링크는 그 종목의 네이버 종목 화면으로 보낸다.
 * KRX 안내(투자주의·공매도 과열 등)도 같이 들어온다 — DART 에는 없지만
 * 보유 종목을 보는 입장에서는 오히려 봐야 할 소식이라 그대로 둔다.
 */
export async function fetchNaverDisclosures(
  ticker: string,
  companyName: string,
  { days = 30, limit = 12 }: { days?: number; limit?: number } = {},
): Promise<FeedItem[]> {
  if (!isStockCode(ticker)) return [];
  let list: Array<{ disclosureId?: number; title?: string; datetime?: string }>;
  try {
    const res = await fetch(
      `https://m.stock.naver.com/api/stock/${ticker}/disclosure?pageSize=30`,
      {
        // 이 API 는 Accept 가 text/html 이면 406 을 준다. JSON 으로 명시한다.
        headers: {
          "User-Agent": FEED_HEADERS["User-Agent"],
          Accept: "application/json",
          Referer: "https://m.stock.naver.com/",
        },
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!res.ok) return [];
    const body = await res.json();
    if (!Array.isArray(body)) return [];
    list = body;
  } catch {
    return [];
  }

  const cutoff = new Date(Date.now() + 9 * 3600_000 - days * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const items: FeedItem[] = [];
  for (const d of list) {
    if (items.length >= limit) break;
    const iso = (d.datetime ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || iso < cutoff) continue;
    // 제목은 손대지 않는다. "(주)에르코스 농업회사법인 ..." 처럼 등기 상호가
    // 우리가 아는 종목명보다 긴 경우가 있어, 앞의 회사명을 떼면 "농업회사법인 ..."
    // 같은 엉뚱한 제목이 된다. 회사명이 앞에 한 번 더 나오는 편이 낫다.
    const title = (d.title ?? "").trim();
    if (!title) continue;
    items.push({
      title,
      url: `https://m.stock.naver.com/domestic/stock/${ticker}/total`,
      date: iso.replace(/-/g, "."),
      isoDate: iso,
      ticker,
      companyName,
    });
  }
  return items;
}
