/**
 * Google News 검색 RSS 읽기. 외부 의존이 없는 순수 함수라 node --test 로 바로 시험한다
 * (googleNewsRss.test.mts). 받아 오기·캐시는 companyFeed.ts 의 fetchGoogleNews.
 */

export interface RssNewsItem {
  title: string;
  url: string;
  /** 표시용 "YYYY.MM.DD HH:mm" (KST) */
  date: string;
  /** 정렬용 "YYYY-MM-DDTHH:mm" (KST) */
  isoDate: string;
  source?: string;
}

/** 뉴스는 이 기간 안의 것만 보여 준다 (공시 피드와 같은 30일). */
export const NEWS_MAX_AGE_DAYS = 30;

/**
 * Google News 검색 RSS → 최신순 limit 건.
 *
 * 검색 RSS 는 관련도순이라 앞에서부터 자르면 몇 달 전 기사가 먼저 잡히고 어제 기사가
 * 빠졌다. 항목을 모두 읽어 발행 시각으로 정렬한 뒤 자르고, NEWS_MAX_AGE_DAYS 보다
 * 오래된 기사는 버린다.
 */
export function parseGoogleNewsRss(xml: string, limit: number, now = Date.now()): RssNewsItem[] {
  const cutoff = new Date(now + 9 * 3600_000 - NEWS_MAX_AGE_DAYS * 86_400_000)
    .toISOString()
    .slice(0, 16);
  const items: RssNewsItem[] = [];
  const seen = new Set<string>();
  const itemRe = /<item>([\s\S]*?)<\/item>/g;
  let m: RegExpExecArray | null;
  while ((m = itemRe.exec(xml)) !== null) {
    const inner = m[1];
    const titleMatch = inner.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/);
    const linkMatch = inner.match(/<link>([\s\S]*?)<\/link>/);
    const pubMatch = inner.match(/<pubDate>([\s\S]*?)<\/pubDate>/);
    const sourceMatch = inner.match(/<source[^>]*>([\s\S]*?)<\/source>/);
    if (!titleMatch || !linkMatch || !pubMatch) continue;

    const iso = toIsoLoose(pubMatch[1].trim());
    if (!/^\d{4}-\d{2}-\d{2}/.test(iso) || iso < cutoff) continue;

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
    // 같은 기사가 여러 매체에 그대로 실린 경우 한 번만
    if (seen.has(title)) continue;
    seen.add(title);

    items.push({
      title,
      url: linkMatch[1].trim(),
      date: formatDisplayFromIso(iso),
      isoDate: iso,
      source,
    });
  }

  items.sort((a, b) => (a.isoDate < b.isoDate ? 1 : a.isoDate > b.isoDate ? -1 : 0));
  return items.slice(0, limit);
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

/** 표시용 "YYYY.MM.DD HH:mm" (isoDate 는 KST wall-clock). */
function formatDisplayFromIso(iso: string): string {
  const m = iso.match(/(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/);
  if (!m) return iso;
  const [, y, mo, d, h, mi] = m;
  return h ? `${y}.${mo}.${d} ${h}:${mi}` : `${y}.${mo}.${d}`;
}
