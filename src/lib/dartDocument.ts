import { inflateRawSync } from "node:zlib";

/**
 * OpenDART 공시서류원본파일 (document.xml).
 *
 * 공시 원문을 서버에서 읽는 유일하게 안정적인 길이다. dart.fss.or.kr 뷰어
 * 화면은 Vercel 같은 데이터센터에서 부르면 막히거나 응답이 오지 않는다
 * (dartCorpCode.ts 주석, 커밋 #15). 뷰어 화면은 이 XML 을 HTML 로 바꿔 보여주는
 * 것이라 내용과 표 구조(행·rowspan·colspan)가 같다.
 *
 *   GET https://opendart.fss.or.kr/api/document.xml?crtfc_key=…&rcept_no=…
 *   → ZIP. 본문은 "{접수번호}.xml", 첨부는 "{접수번호}_{코드}.xml".
 *     오류면 ZIP 대신 <result><status>014</status>… 같은 XML 이 온다.
 *
 * XML 은 dart4.xsd 서식이다. 장 제목은 <TITLE ATOC="Y">, 표 칸은 TD/TH 외에
 * TE(코드가 붙은 칸)·TU(단위 칸)가 있어 TD 로 바꿔 기존 HTML 표 파서에 넘긴다.
 * 줄바꿈은 &cr; 라는 비표준 엔티티로 들어 있다.
 */

const DOCUMENT_URL = "https://opendart.fss.or.kr/api/document.xml";

export class DartDocumentError extends Error {
  constructor(
    public status: string,
    message: string,
  ) {
    super(`document.xml: ${status} ${message}`.trim());
  }
}

export interface DartXmlSection {
  title: string;
  /** TE/TU 를 TD 로 바꾼 HTML 비슷한 조각 — htmlToText·표 파서에 그대로 넘긴다 */
  html: string;
}

export interface DartXmlDocument {
  rcpNo: string;
  documentName: string;
  corpCode?: string;
  corpName?: string;
  /** 장(TITLE) 단위. 표지처럼 제목 앞부분은 title "" 로 첫 장에 담는다. */
  sections: DartXmlSection[];
}

// ──────────────────────────────────────────────
// ZIP
// ──────────────────────────────────────────────

/** ZIP 안의 파일 전부. 중앙 디렉터리를 읽어 크기가 data descriptor 에 있는 경우도 처리한다. */
export function unzipAll(buf: Buffer): Array<{ name: string; data: Buffer }> {
  const out: Array<{ name: string; data: Buffer }> = [];
  // End of central directory — 끝에서 거꾸로 찾는다 (주석이 붙을 수 있다)
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) return out;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("latin1");
    p += 46 + nameLen + extraLen + commentLen;

    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) continue;
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + lNameLen + lExtraLen;
    const raw = buf.subarray(start, start + compSize);
    try {
      out.push({ name, data: method === 0 ? Buffer.from(raw) : inflateRawSync(raw) });
    } catch {
      // 깨진 항목은 건너뛴다
    }
  }
  return out;
}

// ──────────────────────────────────────────────
// XML
// ──────────────────────────────────────────────

/** XML 선언의 encoding 을 보고 디코딩. dart3 시절 문서는 EUC-KR 이다. */
export function decodeXml(data: Buffer): string {
  const head = data.subarray(0, 300).toString("latin1").toLowerCase();
  const enc = head.match(/encoding\s*=\s*["']([\w-]+)["']/)?.[1] ?? "utf-8";
  const label = /euc-kr|ks_c_5601|cp949|ms949|x-windows-949/.test(enc) ? "euc-kr" : "utf-8";
  return new TextDecoder(label).decode(data).replace(/^\uFEFF/, "");
}

/** dart4.xsd → 기존 HTML 파서가 읽는 형태. */
export function xmlToHtmlish(xml: string): string {
  return xml
    .replace(/<\?xml[^>]*\?>/gi, "")
    .replace(/&cr;/gi, "<br/>")
    .replace(/<(\/?)(TE|TU)\b/g, "<$1TD");
}

const textOf = (s: string) =>
  s
    .replace(/<[^>]+>/g, " ")
    .replace(/&cr;/gi, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export function parseDartXml(xml: string, rcpNo: string): DartXmlDocument {
  const documentName = textOf(xml.match(/<DOCUMENT-NAME[^>]*>([\s\S]*?)<\/DOCUMENT-NAME>/i)?.[1] ?? "");
  const company = xml.match(/<COMPANY-NAME([^>]*)>([\s\S]*?)<\/COMPANY-NAME>/i);
  const corpCode = company?.[1].match(/AREGCIK\s*=\s*["'](\d{8})["']/i)?.[1];
  const corpName = company ? textOf(company[2]) || undefined : undefined;

  const bodyStart = xml.search(/<BODY[\s>]/i);
  const body = xmlToHtmlish(bodyStart === -1 ? xml : xml.slice(bodyStart));

  // 목차에 나오는 장 제목. ATOC="Y" 가 없으면 TITLE 전부.
  const titleRe = /<TITLE\b([^>]*)>([\s\S]*?)<\/TITLE>/gi;
  const all: Array<{ idx: number; title: string; toc: boolean }> = [];
  let m: RegExpExecArray | null;
  while ((m = titleRe.exec(body)) !== null) {
    all.push({ idx: m.index, title: textOf(m[2]), toc: /ATOC\s*=\s*["']Y["']/i.test(m[1]) });
  }
  const marks = all.some((t) => t.toc) ? all.filter((t) => t.toc) : all;

  const sections: DartXmlSection[] = [];
  if (marks.length === 0) {
    sections.push({ title: "", html: body });
  } else {
    if (marks[0].idx > 0) {
      const head = body.slice(0, marks[0].idx);
      if (textOf(head).length > 0) sections.push({ title: "", html: head });
    }
    marks.forEach((t, i) => {
      const end = i + 1 < marks.length ? marks[i + 1].idx : body.length;
      sections.push({ title: t.title, html: body.slice(t.idx, end) });
    });
  }
  return { rcpNo, documentName, corpCode, corpName, sections };
}

/**
 * document.xml 받아 본문 XML 을 읽는다.
 * 본문 파일은 "{rcpNo}.xml" — 없으면 이름에 "_"(첨부 표시)가 없는 가장 큰 XML.
 */
export async function fetchDartDocument(
  rcpNo: string,
  apiKey: string,
  timeoutMs = 12000,
): Promise<DartXmlDocument> {
  const qs = new URLSearchParams({ crtfc_key: apiKey, rcept_no: rcpNo });
  const res = await fetch(`${DOCUMENT_URL}?${qs.toString()}`, {
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });
  if (!res.ok) throw new DartDocumentError(`HTTP ${res.status}`, "");
  const buf = Buffer.from(await res.arrayBuffer());

  // 오류는 ZIP 이 아니라 <result><status>…</status><message>…</message></result>
  if (buf.length < 4 || buf.readUInt32LE(0) !== 0x04034b50) {
    const t = buf.toString("utf8");
    const status = t.match(/<status>([^<]*)<\/status>/)?.[1] ?? "?";
    const message = t.match(/<message>([^<]*)<\/message>/)?.[1] ?? t.slice(0, 80);
    throw new DartDocumentError(status, message);
  }

  const files = unzipAll(buf).filter((f) => /\.xml$/i.test(f.name));
  if (files.length === 0) throw new DartDocumentError("zip", "XML 파일이 없습니다");
  const main =
    files.find((f) => f.name.replace(/^.*\//, "").toLowerCase() === `${rcpNo}.xml`) ??
    [...files].filter((f) => !/_/.test(f.name.replace(/^.*\//, ""))).sort((a, b) => b.data.length - a.data.length)[0] ??
    [...files].sort((a, b) => b.data.length - a.data.length)[0];
  return parseDartXml(decodeXml(main.data), rcpNo);
}

// ──────────────────────────────────────────────
// 정정공시 표지
// ──────────────────────────────────────────────

/** "정 정 신 고 (보고)" 장 */
export const isCorrectionCoverTitle = (title: string) => /정\s*정\s*신\s*고|정\s*정\s*보\s*고/.test(title);

/** "2. 정정대상 공시서류의 최초제출일 : 2026년 09월 11일" / "2026-04-03" → "20260911" */
export function originalDateFromCover(text: string): string | null {
  const m = text.match(/최초\s*제출일\s*[:：]?\s*(\d{4})\s*[년.\-/]\s*(\d{1,2})\s*[월.\-/]\s*(\d{1,2})/);
  if (!m) return null;
  return `${m[1]}${m[2].padStart(2, "0")}${m[3].padStart(2, "0")}`;
}
