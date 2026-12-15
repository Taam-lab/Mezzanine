import { inflateRawSync } from "node:zlib";

/**
 * DART 기업고유번호(corp_code) 목록.
 *
 * 공시를 가져오는 길은 두 가지인데 서버에서 쓸 수 있는 건 사실상 하나다.
 *   - opendart.fss.or.kr (공식 OpenAPI): corp_code 가 있어야 한다. 서버용이라 잘 된다.
 *   - dart.fss.or.kr (웹사이트 HTML 검색): 종목코드만으로 되지만, Vercel 같은
 *     데이터센터에서 부르면 막힌다. 실제로 보유 종목(corp_code 있음)은 공시가
 *     나오는데 코벤펀드 기초자산(corp_code 없음)만 비어 있었다.
 *
 * 그래서 종목코드 → corp_code 를 미리 확보해 두고 전부 공식 API 로 간다.
 * 이 목록은 corpCode.xml 한 번 받으면 전부 들어 있다 (ZIP 안에 XML 하나).
 *
 * 10만 건짜리라 요청마다 받을 수는 없다. 호출측(기초자산 찾기)이 결과를 DB 에
 * 저장하고, 대시보드는 저장된 값만 읽는다. 여기서는 람다 수명 동안만 캐시한다.
 */

const CORP_CODE_URL = "https://opendart.fss.or.kr/api/corpCode.xml";
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

let cache: { at: number; map: Map<string, { corpCode: string; name: string }> } | null = null;

/** ZIP 안의 첫 파일을 꺼낸다. corpCode.xml 은 파일 하나짜리 ZIP 이다. */
export function unzipFirstFile(buf: Buffer): Buffer | null {
  if (buf.length < 30 || buf.readUInt32LE(0) !== 0x04034b50) return null;
  const method = buf.readUInt16LE(8);
  const nameLen = buf.readUInt16LE(26);
  const extraLen = buf.readUInt16LE(28);
  let compSize = buf.readUInt32LE(18);
  const start = 30 + nameLen + extraLen;
  if (compSize === 0) {
    // 크기를 data descriptor 에 적는 방식 — 다음 시그니처까지를 데이터로 본다.
    const idx = buf.indexOf(Buffer.from([0x50, 0x4b, 0x07, 0x08]), start);
    compSize = (idx > start ? idx : buf.length) - start;
  }
  const data = buf.subarray(start, start + compSize);
  try {
    return method === 0 ? Buffer.from(data) : inflateRawSync(data);
  } catch {
    return null;
  }
}

const ENTRY_RE =
  /<corp_code>([^<]*)<\/corp_code>\s*<corp_name>([^<]*)<\/corp_name>(?:\s*<corp_eng_name>[^<]*<\/corp_eng_name>)?\s*<stock_code>([^<]*)<\/stock_code>/g;

/** corpCode.xml 본문 → 종목코드별 corp_code. 상장 종목(종목코드 6자리)만 담는다. */
export function parseCorpCodeXml(xml: string): Map<string, { corpCode: string; name: string }> {
  const map = new Map<string, { corpCode: string; name: string }>();
  ENTRY_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ENTRY_RE.exec(xml)) !== null) {
    const stock = m[3].trim();
    if (!/^\d{6}$/.test(stock)) continue;
    const corpCode = m[1].trim();
    if (!/^\d{8}$/.test(corpCode)) continue;
    // 같은 종목코드가 두 번 나오면 먼저 나온 것을 쓴다.
    if (!map.has(stock)) map.set(stock, { corpCode, name: m[2].trim() });
  }
  return map;
}

/**
 * 종목코드 → corp_code 전체 맵. 실패하면 null (호출측이 그냥 건너뛴다).
 * 받은 결과는 람다 수명 동안 재사용한다.
 */
export async function fetchCorpCodeIndex(
  apiKey: string,
): Promise<Map<string, { corpCode: string; name: string }> | null> {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.map;
  try {
    const res = await fetch(`${CORP_CODE_URL}?crtfc_key=${apiKey}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    // 키가 틀리면 ZIP 이 아니라 XML 로 된 에러가 온다.
    if (buf.length < 100 || buf.readUInt32LE(0) !== 0x04034b50) return null;
    const xmlBuf = unzipFirstFile(buf);
    if (!xmlBuf) return null;
    const map = parseCorpCodeXml(xmlBuf.toString("utf-8"));
    if (map.size === 0) return null;
    cache = { at: Date.now(), map };
    return map;
  } catch {
    return null;
  }
}
