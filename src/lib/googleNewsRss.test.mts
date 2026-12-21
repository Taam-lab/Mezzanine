// Google News 검색 RSS 읽기 시험. 실행: npm test
// 항목 모양은 news.google.com/rss/search 응답을 줄인 것이다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NEWS_MAX_AGE_DAYS, parseGoogleNewsRss } from "./googleNewsRss.ts";

const NOW = Date.parse("2026-12-21T01:00:00Z"); // KST 2026-12-21 10:00

function item(title: string, pubDate: string, source = "테스트일보"): string {
  return (
    `<item><title>${title} - ${source}</title>` +
    `<link>https://news.google.com/rss/articles/${encodeURIComponent(title)}</link>` +
    `<guid isPermaLink="false">x</guid><pubDate>${pubDate}</pubDate>` +
    `<description>&lt;a href="x"&gt;${title}&lt;/a&gt;</description>` +
    `<source url="https://example.com">${source}</source></item>`
  );
}
const rss = (...items: string[]) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><rss version="2.0"><channel>` +
  `<title>"다보링크 주식" - Google 뉴스</title>${items.join("")}</channel></rss>`;

test("관련도순 RSS 를 발행 시각 최신순으로 정렬해 자른다", () => {
  // 검색 RSS 는 관련도순 — 오래된 기사가 앞에 온다
  const xml = rss(
    item("다보링크, 전환사채 발행 결정", "Mon, 30 Nov 2026 08:00:00 GMT"),
    item("다보링크 3분기 실적", "Fri, 13 Nov 2026 09:30:00 GMT"),
    item("다보링크 주가 급등", "Sun, 20 Dec 2026 23:10:00 GMT"),
    item("다보링크 공급계약 체결", "Mon, 14 Dec 2026 05:47:00 GMT"),
  );
  const got = parseGoogleNewsRss(xml, 3, NOW);
  assert.deepEqual(
    got.map((n) => n.title),
    ["다보링크 주가 급등", "다보링크 공급계약 체결", "다보링크, 전환사채 발행 결정"],
  );
  // GMT → KST: 12/20 23:10 GMT 는 12/21 08:10 KST
  assert.equal(got[0].isoDate, "2026-12-21T08:10");
  assert.equal(got[0].date, "2026.12.21 08:10");
  assert.equal(got[0].source, "테스트일보");
});

test(`${NEWS_MAX_AGE_DAYS}일보다 오래된 기사는 버린다`, () => {
  const xml = rss(
    item("옛 기사", "Wed, 05 Nov 2025 01:00:00 GMT"),
    item("한 달 조금 넘은 기사", "Thu, 19 Nov 2026 00:00:00 GMT"),
    item("한 달 안의 기사", "Mon, 23 Nov 2026 00:00:00 GMT"),
  );
  assert.deepEqual(
    parseGoogleNewsRss(xml, 8, NOW).map((n) => n.title),
    ["한 달 안의 기사"],
  );
});

test("같은 제목은 한 번만, 발행일 없는 항목은 건너뛴다", () => {
  const xml = rss(
    item("다보링크 상장폐지 우려 안내", "Wed, 16 Dec 2026 08:49:00 GMT", "A경제"),
    item("다보링크 상장폐지 우려 안내", "Wed, 16 Dec 2026 09:10:00 GMT", "B일보"),
    `<item><title>날짜 없는 기사 - C신문</title><link>https://example.com/c</link></item>`,
  );
  const got = parseGoogleNewsRss(xml, 8, NOW);
  assert.equal(got.length, 1);
  assert.equal(got[0].title, "다보링크 상장폐지 우려 안내");
});

test("제목의 HTML 엔티티를 풀고 언론사 꼬리를 뗀다", () => {
  const xml = rss(item("케이씨티 &quot;실질심사 제외&quot; &amp; 거래 재개", "Mon, 30 Nov 2026 09:00:00 GMT"));
  const [n] = parseGoogleNewsRss(xml, 8, NOW);
  assert.equal(n.title, '케이씨티 "실질심사 제외" & 거래 재개');
  assert.equal(n.source, "테스트일보");
});
