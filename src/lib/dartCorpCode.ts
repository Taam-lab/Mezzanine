import { inflateRawSync } from "node:zlib";
import { isStockCode } from "@/lib/utils";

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

/**
 * <list> 한 덩어리씩 떼어 그 안에서 태그별로 값을 읽는다.
 *
 * 처음엔 corp_code → corp_name → stock_code 가 이 순서로 붙어 있다고 보고 정규식
 * 하나로 긁었는데, 실제 파일에서는 3,946건을 읽고도 찾는 종목이 하나도 안 맞았다.
 * 필드 사이에 다른 태그가 끼거나 순서가 다른 항목이 섞여 있다는 뜻이다.
 * 덩어리로 자른 뒤 태그 이름으로 찾으면 순서·추가 필드에 영향을 받지 않는다.
 */
const LIST_RE = /<list>([\s\S]*?)<\/list>/g;
const tag = (block: string, name: string): string =>
  block.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1]?.trim() ?? "";

/** corpCode.xml 본문 → 종목코드별 corp_code. 상장 종목(종목코드 6자리)만 담는다. */
export function parseCorpCodeXml(xml: string): Map<string, { corpCode: string; name: string }> {
  const map = new Map<string, { corpCode: string; name: string }>();
  LIST_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = LIST_RE.exec(xml)) !== null) {
    const block = m[1];
    const stock = tag(block, "stock_code");
    if (!isStockCode(stock)) continue;
    const corpCode = tag(block, "corp_code");
    if (!/^\d{8}$/.test(corpCode)) continue;
    // 같은 종목코드가 두 번 나오면 먼저 나온 것을 쓴다.
    if (!map.has(stock)) map.set(stock, { corpCode, name: tag(block, "corp_name") });
  }
  return map;
}

export interface CorpCodeIndexResult {
  map: Map<string, { corpCode: string; name: string }> | null;
  /** 실패했을 때 어느 단계에서 왜 막혔는지. 조용히 0건으로 끝나면 원인을 알 수 없다. */
  reason: string;
}

/**
 * 종목코드 → corp_code 전체 맵. 받은 결과는 람다 수명 동안 재사용한다.
 * 실패하면 map 은 null 이고 reason 에 이유가 담긴다 (API 키는 담지 않는다).
 */
export async function fetchCorpCodeIndex(apiKey: string): Promise<CorpCodeIndexResult> {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) {
    return { map: cache.map, reason: `캐시 ${cache.map.size}건` };
  }
  try {
    const res = await fetch(`${CORP_CODE_URL}?crtfc_key=${apiKey}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return { map: null, reason: `HTTP ${res.status}` };
    const buf = Buffer.from(await res.arrayBuffer());
    // 키가 틀리거나 한도를 넘으면 ZIP 이 아니라 XML 로 된 에러가 온다.
    if (buf.length < 100 || buf.readUInt32LE(0) !== 0x04034b50) {
      const head = buf.toString("utf-8", 0, Math.min(buf.length, 300)).replace(/\s+/g, " ");
      const status = head.match(/<status>(\d+)<\/status>/)?.[1];
      const message = head.match(/<message>([^<]*)<\/message>/)?.[1];
      return {
        map: null,
        reason: status
          ? `DART 응답 status ${status}${message ? ` (${message})` : ""}`
          : `ZIP 이 아님 (${buf.length}바이트)`,
      };
    }
    const xmlBuf = unzipFirstFile(buf);
    if (!xmlBuf) return { map: null, reason: "압축 해제 실패" };
    const map = parseCorpCodeXml(xmlBuf.toString("utf-8"));
    if (map.size === 0) return { map: null, reason: "XML 에서 상장 종목을 못 찾음" };
    cache = { at: Date.now(), map };
    return { map, reason: `${map.size}건 확보` };
  } catch (e) {
    return { map: null, reason: `조회 실패: ${e instanceof Error ? e.message : String(e)}` };
  }
}
