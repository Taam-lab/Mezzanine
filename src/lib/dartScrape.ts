/**
 * DART 공시 원문 스크래핑 (공개 뷰어)
 * 정형 API가 못 넘겨주는 조항(풋/콜 옵션 등)과, 정형 API가 비어 있을 때의
 * 발행조건 표를 얻기 위해 사용.
 *
 * 뷰어 화면(main.do)에는 세 가지가 들어 있다.
 *   - 목차(makeToc): 문서 안의 장(章)마다 dcmNo/eleId/offset/length/dtd.
 *     viewer.do 에 이 값을 그대로 주면 그 장만 받는다.
 *   - 본문선택(family): 같은 보고서의 정정 이력 전체 (최신순, 맨 끝이 최초 제출본).
 *   - 첨부선택: 대표이사 확인·이사회의사록 등. 발행조건과 무관하다.
 *
 * 예전에는 main.do 에서 dcmNo 처럼 보이는 숫자를 모두 긁어 12개까지 동시에 받았다.
 * 첨부(대표이사 확인 등)의 dcmNo 가 먼저 잡히는 데다 정정공시는 이전 정정본의
 * 첨부까지 목록에 끼어, 정작 본문이 12개 밖으로 밀려 "본문 내용을 확인할 수
 * 없습니다" 로 끝났다. 동시 요청이 몰리면 DART 가 503 도 돌려준다.
 * 지금은 목차를 읽어 필요한 장만 순서대로 받는다.
 *
 * 운영(Vercel)에서는 이 웹사이트가 막힌다 — 데이터센터에서 부르면 응답이 없거나
 * 끊긴다(dartCorpCode.ts 주석). 그래서 DART_API_KEY 가 있으면 공식 API 의
 * 공시서류원본파일(dartDocument.ts)을 먼저 읽고, 웹사이트는 시간 예산(WebBudget)
 * 안에서만 보조로 시도한다. 재시도까지 기다리다 함수 제한시간을 넘기면 화면에는
 * JSON 대신 타임아웃 응답이 가서 "서버와 통신 중 오류" 만 보인다.
 */

import {
  fetchDartDocument,
  isCorrectionCoverTitle,
  originalDateFromCover,
  type DartXmlDocument,
} from "@/lib/dartDocument";

const BASE = "https://dart.fss.or.kr";

const HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "ko-KR,ko;q=0.9",
};

export function htmlToText(html: string): string {
  return html
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, c) => String.fromCharCode(Number(c)))
    .replace(/\s+/g, " ")
    .trim();
}

function isRealContent(text: string): boolean {
  const strong = (text.match(/이자율|만기일|납입일|전환가액|전환청구|행사가액|교환가액|표면금리|수익률|사채의\s*권면|매도청구권|조기상환/g) ?? []).length;
  return strong >= 3 && text.length >= 500;
}

function relevanceScore(text: string): number {
  return (
    (text.match(/전환|교환|사채|발행|이자율|만기|전환가|납입|매도청구|조기상환|풋옵션|콜옵션/g) ?? []).length
  );
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * DART 뷰어는 요청이 몰리면 503 을 주거나 연결을 끊는다. 한 번 실패로 포기하지
 * 않고 잠깐 쉬었다 다시 받는다. 4xx 는 다시 해도 같으니 바로 실패.
 */
export interface WebBudget {
  /** 이 시각(ms)이 지나면 더 요청하지 않는다 */
  deadline?: number;
  /** 요청 한 번의 제한시간 (기본 10초) */
  timeoutMs?: number;
  /** 시도 횟수 (기본 3) */
  attempts?: number;
}

async function fetchWithRetry(url: string, init: RequestInit, budget: WebBudget = {}): Promise<Response> {
  const attempts = budget.attempts ?? 3;
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await sleep(400 * i);
    const left = budget.deadline ? budget.deadline - Date.now() : Infinity;
    if (left < 800) {
      lastErr = lastErr ?? new Error("시간 예산 초과");
      break;
    }
    try {
      const res = await fetch(url, {
        // Next 데이터 캐시에 넣지 않는다 — 정정 이력(family)·세션 쿠키가 굳는다.
        cache: "no-store",
        ...init,
        signal: AbortSignal.timeout(Math.min(budget.timeoutMs ?? 10000, left)),
      });
      if (res.ok) return res;
      lastErr = new Error(`HTTP ${res.status}`);
      if (res.status < 500) break;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

async function readHtml(res: Response): Promise<string> {
  const ct = (res.headers.get("content-type") ?? "").toLowerCase();
  const buf = await res.arrayBuffer();
  const isEucKr = (s: string) => /euc-kr|ks_c_5601|cp949|ms949|x-windows-949/.test(s);
  if (isEucKr(ct)) return new TextDecoder("euc-kr").decode(buf);
  if (/charset=/.test(ct)) return new TextDecoder("utf-8").decode(buf);
  // 헤더에 charset 이 없으면 문서 앞부분의 <meta charset> 을 본다
  // (거래소 경유 공시 본문은 헤더 없이 EUC-KR 로 온다).
  const head = new TextDecoder("latin1").decode(buf.slice(0, 2048)).toLowerCase();
  const meta = head.match(/<meta[^>]+charset=["']?\s*([\w-]+)/);
  if (meta && isEucKr(meta[1])) return new TextDecoder("euc-kr").decode(buf);
  return new TextDecoder("utf-8").decode(buf);
}

// ──────────────────────────────────────────────
// 뷰어 화면(main.do) 읽기
// ──────────────────────────────────────────────

export interface DartTocNode {
  title: string;
  rcpNo: string;
  dcmNo: string;
  eleId: string;
  offset: string;
  length: string;
  dtd: string;
}

export interface DartFamilyEntry {
  rcpNo: string;
  /** YYYYMMDD (접수번호 앞 8자리) */
  date: string;
  /** "[정정]" 표시가 붙은 정정본인지 */
  corrected: boolean;
}

export interface DartFilingPage {
  rcpNo: string;
  /** <title> — "LS전선/주요사항보고서(교환사채권발행결정)/2026.10.30" */
  title: string;
  corpCode?: string;
  corpName?: string;
  /** 화면의 법인구분 표시: 유(유가)/코(코스닥)/넥(코넥스)/기(기타) */
  corpClassTag?: string;
  toc: DartTocNode[];
  /** 같은 보고서의 본문 이력 (접수번호 내림차순). 정정이 없으면 비어 있다. */
  family: DartFamilyEntry[];
  cookie?: string;
}

/** main.do 의 makeToc() 안 `nodeN['key'] = "value";` 들을 장 단위로 묶는다. */
export function parseTocNodes(html: string, rcpNo: string): DartTocNode[] {
  const nodes = parseMakeTocNodes(html, rcpNo);
  if (nodes.length > 0) return nodes;
  // 거래소(KRX) 경유 공시(전환가액의조정 등)는 목차 없이 본문 한 장을
  // viewDoc("rcpNo", "dcmNo", "0", "0", "0", "HTML", "") 로 바로 연다.
  const direct = html.match(
    /viewDoc\(\s*"(\d{14})"\s*,\s*"(\d+)"\s*,\s*"(\d*)"\s*,\s*"(\d*)"\s*,\s*"(\d*)"\s*,\s*"([^"]+)"/,
  );
  if (!direct) return [];
  const title = html.match(/<title>([^<]*)<\/title>/i)?.[1]?.split("/")[1]?.trim() ?? "";
  return [
    {
      title,
      rcpNo: direct[1],
      dcmNo: direct[2],
      eleId: direct[3] || "0",
      offset: direct[4] || "0",
      length: direct[5] || "0",
      dtd: direct[6],
    },
  ];
}

function parseMakeTocNodes(html: string, rcpNo: string): DartTocNode[] {
  const start = html.indexOf("function makeToc");
  if (start === -1) return [];
  const end = html.indexOf("jstree(", start);
  const block = html.slice(start, end === -1 ? undefined : end);
  const nodes: DartTocNode[] = [];
  let cur: Record<string, string> | null = null;
  const re = /node\d+\[['"](\w+)['"]\]\s*=\s*"([^"]*)"/g;
  let m: RegExpExecArray | null;
  const flush = () => {
    if (cur && cur.dcmNo && cur.eleId) {
      nodes.push({
        title: (cur.text ?? "").replace(/\s+/g, " ").trim(),
        rcpNo: cur.rcpNo || rcpNo,
        dcmNo: cur.dcmNo,
        eleId: cur.eleId,
        offset: cur.offset ?? "0",
        length: cur.length ?? "0",
        dtd: cur.dtd || "dart3.xsd",
      });
    }
  };
  while ((m = re.exec(block)) !== null) {
    if (m[1] === "text") {
      flush();
      cur = {};
    }
    if (cur) cur[m[1]] = m[2];
  }
  flush();
  return nodes;
}

/** "본문선택" 목록 — 같은 보고서의 정정 이력. */
export function parseFamily(html: string): DartFamilyEntry[] {
  const sel = html.match(/<select[^>]*id=["']family["'][^>]*>([\s\S]*?)<\/select>/i);
  if (!sel) return [];
  const out: DartFamilyEntry[] = [];
  const re = /<option[^>]*value=["']rcpNo=(\d{14})["'][^>]*>([\s\S]*?)<\/option>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sel[1])) !== null) {
    out.push({ rcpNo: m[1], date: m[1].slice(0, 8), corrected: /\[\s*정정\s*\]/.test(m[2]) });
  }
  // 화면은 최신순이지만 순서에 기대지 않는다.
  out.sort((a, b) => (a.rcpNo < b.rcpNo ? 1 : a.rcpNo > b.rcpNo ? -1 : 0));
  return out;
}

export async function fetchFilingPage(rcpNo: string, budget?: WebBudget): Promise<DartFilingPage> {
  const headers = { ...HEADERS };
  const res = await fetchWithRetry(`${BASE}/dsaf001/main.do?rcpNo=${rcpNo}`, { headers }, budget);
  const html = await readHtml(res);
  const setCookie = res.headers.get("set-cookie");

  const corp = html.match(/openCorpInfoNew\(\s*['"](\d{8})['"][^)]*\)[^>]*>\s*([^<]+?)\s*</);
  const tag = html.match(/<span class=["']tagCom_[^"']*["'][^>]*>\s*([^<\s]+)\s*<\/span>/);
  return {
    rcpNo,
    title: htmlToText(html.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? ""),
    corpCode: corp?.[1],
    corpName: corp?.[2] ? htmlToText(corp[2]) : undefined,
    corpClassTag: tag?.[1],
    toc: parseTocNodes(html, rcpNo),
    family: parseFamily(html),
    cookie: setCookie ? setCookie.split(";")[0] : undefined,
  };
}

/** 목차의 한 장(章)만 받는다. */
export async function fetchTocSectionHtml(
  page: DartFilingPage,
  node: DartTocNode,
  budget?: WebBudget,
): Promise<string> {
  const url =
    `${BASE}/report/viewer.do?rcpNo=${node.rcpNo}&dcmNo=${node.dcmNo}&eleId=${node.eleId}` +
    `&offset=${node.offset}&length=${node.length}&dtd=${node.dtd}`;
  const headers: Record<string, string> = {
    ...HEADERS,
    Referer: `${BASE}/dsaf001/main.do?rcpNo=${page.rcpNo}`,
  };
  if (page.cookie) headers.Cookie = page.cookie;
  const res = await fetchWithRetry(url, { headers }, budget);
  return readHtml(res);
}

/** 정정공시 맨 앞의 "정정신고(보고)" 장 — 정정 전/후가 나란히 있어 그대로 읽으면 섞인다. */
export function isCorrectionCoverNode(node: DartTocNode): boolean {
  return /정\s*정\s*신\s*고|정\s*정\s*보\s*고/.test(node.title);
}

/** 발행결정 본문 장 ("전환사채권 발행결정" 등). */
export function findDecisionNode(toc: DartTocNode[]): DartTocNode | undefined {
  return toc.find((n) => /사채권?\s*발행\s*결정/.test(n.title) && !isCorrectionCoverNode(n));
}

// ──────────────────────────────────────────────
// 발행결정 문서 (파싱용)
// ──────────────────────────────────────────────

export interface DecisionDocument {
  /** 원문을 어디서 읽었나 — 공식 API 원본파일 / 웹사이트 뷰어 */
  source: "opendart" | "website";
  /** 사용자가 준 접수번호 */
  requestedRcpNo: string;
  /** 실제로 본문을 읽은 접수번호 (정정 이력의 최신본일 수 있다) */
  usedRcpNo: string;
  /** 보고서명 — "주요사항보고서(교환사채권발행결정)" / 뷰어 제목 */
  title: string;
  requestedTitle: string;
  /** 발행결정 장 제목 ("교환사채권 발행결정") — 보고서명으로 종류를 모를 때 쓴다 */
  decisionTitle?: string;
  corpCode?: string;
  corpName?: string;
  /** 발행결정 장의 HTML. 못 찾으면 undefined. */
  decisionHtml?: string;
  /** 정정신고 표지를 뺀 본문 텍스트 (풋/콜 추출용) */
  bodyText: string;
  /** 최초 제출본의 접수일 (YYYYMMDD). 정형 API 의 조회 기준이다. */
  originalDate: string;
  /** 정정공시인데 표지에서 최초제출일을 못 읽었으면 false (originalDate 는 접수일로 채움) */
  originalDateKnown: boolean;
  originalRcpNo?: string;
  /** 정정 이력 접수번호 (아는 만큼, 최신순) */
  familyRcpNos: string[];
}

const DECISION_TITLE_RE = /사채권?\s*발행\s*결정/;

/**
 * 웹사이트 뷰어로 발행결정 공시 본문을 받는다.
 *
 * 정정 이력이 있으면 가장 최근 본문을 읽는다. 정정공시는 최초 공시의 조건을
 * 바꾸므로(납입일·만기·발행금액 등) 최초 공시를 붙여 넣어도 최신 조건이 맞다.
 * [첨부정정] 처럼 본문 없이 첨부만 고친 공시도 같은 길로 본문을 찾는다.
 */
export async function fetchDecisionDocument(rcpNo: string, budget?: WebBudget): Promise<DecisionDocument> {
  const requestedPage = await fetchFilingPage(rcpNo, budget);
  const family = requestedPage.family;
  const familyRcpNos = family.map((f) => f.rcpNo);
  const original =
    [...family].reverse().find((f) => !f.corrected) ?? family[family.length - 1];
  const originalRcpNo = original?.rcpNo ?? rcpNo;

  // 최신 본문부터 발행결정 장이 있는 곳을 찾는다 (최대 3개 화면).
  const candidates = [...new Set([...familyRcpNos, rcpNo])]
    .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
  let usedPage = requestedPage;
  let node: DartTocNode | undefined;
  let tried = 0;
  for (const cand of candidates) {
    if (tried >= 3) break;
    const page = cand === rcpNo ? requestedPage : await fetchFilingPage(cand, budget).catch(() => null);
    tried++;
    if (!page) continue;
    const n = findDecisionNode(page.toc);
    if (n) {
      usedPage = page;
      node = n;
      break;
    }
  }
  if (!node) usedPage = requestedPage;

  let decisionHtml: string | undefined;
  let bodyText = "";
  if (node) {
    decisionHtml = await fetchTocSectionHtml(usedPage, node, budget);
    bodyText = htmlToText(decisionHtml);
  } else {
    bodyText = await fetchBodyTextFromPage(usedPage, budget);
  }

  return {
    source: "website",
    requestedRcpNo: rcpNo,
    usedRcpNo: usedPage.rcpNo,
    title: usedPage.title,
    requestedTitle: requestedPage.title,
    decisionTitle: node?.title,
    corpCode: requestedPage.corpCode,
    corpName: requestedPage.corpName,
    decisionHtml,
    bodyText,
    originalDate: originalRcpNo.slice(0, 8),
    originalDateKnown: true,
    originalRcpNo,
    familyRcpNos,
  };
}

/** 정정신고 표지를 뺀 장들을 순서대로 받아 이어 붙인다. */
async function fetchBodyTextFromPage(page: DartFilingPage, budget?: WebBudget): Promise<string> {
  const nodes = page.toc.filter((n) => !isCorrectionCoverNode(n));
  const parts: string[] = [];
  for (const n of nodes) {
    try {
      parts.push(htmlToText(await fetchTocSectionHtml(page, n, budget)));
    } catch {
      // 한 장 실패는 건너뛴다 — 나머지로 판단
    }
  }
  return parts.join(" ");
}

// ──────────────────────────────────────────────
// 공식 API (공시서류원본파일) — 운영에서 쓰는 길
// ──────────────────────────────────────────────

const OPENDART_LIST = "https://opendart.fss.or.kr/api/list.json";

function decisionSection(doc: DartXmlDocument) {
  const body = doc.sections.filter((s) => !isCorrectionCoverTitle(s.title));
  return (
    body.find((s) => DECISION_TITLE_RE.test(s.title)) ??
    // 장 제목이 다르게 붙은 문서: 발행결정 표의 항목이 보이는 장
    body.find((s) => {
      const t = htmlToText(s.html);
      return /사채의\s*종류/.test(t) && /(?:전환|교환|행사)\s*가액/.test(t) && /사채\s*만기일/.test(t);
    })
  );
}

function coverOriginalDate(doc: DartXmlDocument): string | null {
  const cover = doc.sections.find((s) => isCorrectionCoverTitle(s.title));
  return cover ? originalDateFromCover(htmlToText(cover.html)) : null;
}

const nonCoverText = (doc: DartXmlDocument) =>
  doc.sections
    .filter((s) => !isCorrectionCoverTitle(s.title))
    .map((s) => htmlToText(s.html))
    .join(" ");

const mezzKind = (s: string | undefined) =>
  !s ? null : /전환사채/.test(s) ? "CB" : /신주인수권부사채/.test(s) ? "BW" : /교환사채/.test(s) ? "EB" : null;

const ymd = (d: Date) =>
  `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;

type DecisionSectionT = NonNullable<ReturnType<typeof decisionSection>>;

interface ListItem {
  rcept_no?: string;
  report_nm?: string;
}

/** 이 회사의 같은 종류 발행결정 공시 목록 (최초제출일 ~ 오늘). */
async function listDecisionFilings(
  corpCode: string,
  originalDate: string,
  kind: string | null,
  apiKey: string,
  deadline: number,
): Promise<ListItem[]> {
  const qs = new URLSearchParams({
    crtfc_key: apiKey,
    corp_code: corpCode,
    bgn_de: originalDate,
    end_de: ymd(new Date()),
    page_count: "100",
  });
  const res = await fetch(`${OPENDART_LIST}?${qs.toString()}`, {
    signal: AbortSignal.timeout(Math.max(1000, Math.min(8000, deadline - Date.now()))),
    cache: "no-store",
  });
  if (!res.ok) return [];
  const data = (await res.json()) as { status?: string; list?: ListItem[] };
  return (data.list ?? [])
    .filter((it) => !!it.rcept_no && /발행\s*결정/.test(it.report_nm ?? ""))
    .filter((it) => !kind || mezzKind(it.report_nm) === kind)
    .sort((a, b) => (a.rcept_no! < b.rcept_no! ? 1 : a.rcept_no! > b.rcept_no! ? -1 : 0));
}

/**
 * 같은 보고서의 본문이 있는 최신 접수본을 찾는다.
 * 웹사이트의 "본문선택"(정정 이력) 목록을 못 쓰니 list.json 으로 이 회사의 같은 종류
 * 발행결정 공시를 훑고, 문서마다 최초제출일(정정본은 표지, 아니면 접수일)이 같은지로
 * 같은 보고서인지 확인한다.
 *   1) 요청한 공시보다 나중의 정정본 — 최초 공시를 붙여 넣어도 정정 후 조건으로 채운다.
 *   2) 요청한 공시에 발행결정 장이 없으면([첨부정정]) 그 이전 접수본까지.
 */
async function findNewestBody(
  requested: DartXmlDocument,
  originalDate: string,
  needOlder: boolean,
  apiKey: string,
  deadline: number,
): Promise<{ doc: DartXmlDocument; section?: DecisionSectionT; family: string[]; originalRcpNo?: string } | null> {
  if (!requested.corpCode) return null;
  const kind = mezzKind(requested.documentName) ?? mezzKind(nonCoverText(requested).slice(0, 2000));
  const items = await listDecisionFilings(requested.corpCode, originalDate, kind, apiKey, deadline);
  const rcpNo = requested.rcpNo;
  const originals = items.filter((it) => it.rcept_no!.startsWith(originalDate) && !/정정/.test(it.report_nm ?? ""));
  const originalRcpNo = originals.length === 1 ? originals[0].rcept_no : undefined;

  const newer = items.filter((it) => it.rcept_no! > rcpNo && /정정/.test(it.report_nm ?? ""));
  const older = needOlder ? items.filter((it) => it.rcept_no! < rcpNo) : [];
  let tried = 0;
  for (const it of [...newer, ...older]) {
    if (tried >= 4 || deadline - Date.now() < 3000) break;
    tried++;
    const cand = it.rcept_no!;
    try {
      const doc = await fetchDartDocument(cand, apiKey, Math.min(12000, deadline - Date.now()));
      const section = decisionSection(doc);
      if (!section) continue;
      const od = coverOriginalDate(doc) ?? cand.slice(0, 8);
      if (od !== originalDate) continue;
      return { doc, section, family: [cand, rcpNo], originalRcpNo };
    } catch {
      // 다음 후보
    }
  }
  // 더 나은 본문은 없지만 최초 공시 접수번호는 알았다
  return originalRcpNo ? { doc: requested, family: [rcpNo], originalRcpNo } : null;
}

/** 공식 API 원본파일로 발행결정 공시를 읽는다. 웹사이트판 fetchDecisionDocument 와 같은 모양. */
export async function fetchDecisionDocumentOfficial(
  rcpNo: string,
  apiKey: string,
  deadline = Date.now() + 25000,
): Promise<DecisionDocument> {
  const requested = await fetchDartDocument(rcpNo, apiKey, Math.min(12000, Math.max(1000, deadline - Date.now())));
  const hasCover = requested.sections.some((s) => isCorrectionCoverTitle(s.title));
  const coverDate = coverOriginalDate(requested);
  const originalDate = coverDate ?? rcpNo.slice(0, 8);
  let used = requested;
  let section = decisionSection(requested);
  let familyRcpNos: string[] = [rcpNo];
  let originalRcpNo: string | undefined = hasCover ? undefined : rcpNo;

  if (requested.corpCode && deadline - Date.now() > 3000) {
    const hit = await findNewestBody(requested, originalDate, !section, apiKey, deadline).catch(() => null);
    if (hit) {
      originalRcpNo = originalRcpNo ?? hit.originalRcpNo;
      if (hit.section) {
        used = hit.doc;
        section = hit.section;
        familyRcpNos = hit.family;
      }
    }
  }

  return {
    source: "opendart",
    requestedRcpNo: rcpNo,
    usedRcpNo: used.rcpNo,
    title: used.documentName,
    requestedTitle: requested.documentName,
    decisionTitle: section?.title,
    corpCode: requested.corpCode ?? used.corpCode,
    corpName: requested.corpName ?? used.corpName,
    decisionHtml: section?.html,
    bodyText: section ? htmlToText(section.html) : nonCoverText(used),
    originalDate,
    originalDateKnown: !hasCover || !!coverDate,
    originalRcpNo,
    familyRcpNos: [...new Set([...familyRcpNos, ...(originalRcpNo ? [originalRcpNo] : [])])],
  };
}

// ──────────────────────────────────────────────
// 본문 텍스트 (풋/콜·전환가액 조정 추출용, 기존 호출부 호환)
// ──────────────────────────────────────────────

/**
 * 공시 본문 텍스트 (정정신고 표지 제외).
 *
 * DART_API_KEY 가 있으면 공식 API 원본파일을 먼저 읽는다. 본문이 없는
 * [첨부정정] 이면 같은 보고서의 최신 본문으로 간다. 거래소 경유 공시처럼 원본파일이
 * 없는 공시는 웹사이트 뷰어로 받는다 (운영에서는 막힐 수 있다).
 */
export async function fetchDisclosureBodyText(
  rcpNo: string,
  opts: { apiKey?: string; budget?: WebBudget } = {},
): Promise<string> {
  const apiKey = opts.apiKey ?? process.env.DART_API_KEY;
  const deadline = opts.budget?.deadline ?? Date.now() + 25000;
  const errors: string[] = [];
  if (apiKey) {
    try {
      const doc = await fetchDartDocument(rcpNo, apiKey, Math.min(12000, Math.max(1000, deadline - Date.now())));
      const text = nonCoverText(doc);
      if (isRealContent(text)) return text;
      if (coverOriginalDate(doc) && doc.corpCode) {
        const d = await fetchDecisionDocumentOfficial(rcpNo, apiKey, deadline);
        if (isRealContent(d.bodyText)) return d.bodyText;
      }
      errors.push("공식 API 원본파일에 본문 없음");
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
    }
  }
  if (deadline - Date.now() < 2000) throw new Error(`본문을 읽지 못했습니다: ${errors.join(" / ") || "시간 초과"}`);
  return fetchDisclosureBodyTextWeb(rcpNo, opts.budget).catch((e) => {
    throw new Error([...errors, e instanceof Error ? e.message : String(e)].join(" / "));
  });
}

/**
 * DART 공개 뷰어에서 공시 본문 텍스트 추출.
 *
 * 목차를 읽어 정정신고 표지를 뺀 장들을 받는다. 본문이 없는 [첨부정정] 이면
 * 정정 이력의 최신 본문으로 간다. 목차를 못 읽는 옛 화면은 예전 방식으로 받는다.
 */
async function fetchDisclosureBodyTextWeb(rcpNo: string, budget?: WebBudget): Promise<string> {
  let page: DartFilingPage | null = null;
  try {
    page = await fetchFilingPage(rcpNo, budget);
  } catch {
    page = null;
  }

  if (page && page.toc.length > 0) {
    let text = await fetchBodyTextFromPage(page, budget);
    if (!isRealContent(text)) {
      const latest = page.family.find((f) => f.rcpNo !== rcpNo);
      if (latest) {
        try {
          const latestPage = await fetchFilingPage(latest.rcpNo, budget);
          const alt = await fetchBodyTextFromPage(latestPage, budget);
          if (isRealContent(alt)) text = alt;
        } catch {
          // 최신본도 실패하면 아래에서 판정
        }
      }
    }
    if (isRealContent(text)) return text;
  }

  return legacyFetchBodyText(rcpNo, budget);
}

function collectDocPatterns(html: string, docUrls: Set<string>, dcmNos: Set<string>): void {
  for (const m of html.matchAll(/<(?:frame|iframe)[^>]+src=["']([^"']+)["']/gi)) {
    const u = m[1].replace(/&amp;/g, "&").trim();
    if (u && !u.startsWith("javascript") && u !== "about:blank") {
      docUrls.add(u.startsWith("http") ? u : `${BASE}${u.startsWith("/") ? u : "/" + u}`);
    }
  }
  for (const m of html.matchAll(/["'(]([^"'()]*\/report\/viewer\.do\?[^"'()]+)["')]/gi)) {
    const u = m[1].replace(/&amp;/g, "&");
    docUrls.add(u.startsWith("http") ? u : `${BASE}${u}`);
  }
  const dcmPatterns = [
    // 본문 viewDoc("rcpNo", "dcmNo", ...) 를 첨부보다 먼저 담는다.
    /(?:goView|viewDoc|fn_view|openDoc|viewReport|openPdfDownload|openSelected)\s*\(\s*['"]?\d*['"]?\s*,\s*['"]?(\d{6,12})/gi,
    /['"]?dcmNo['"]?\s*[:=,]\s*['"]?(\d{6,12})/gi,
    /name=["']dcmNo["']\s+value=["'](\d{6,12})["']/gi,
    /value=["'](\d{6,12})["']\s+name=["']dcmNo["']/gi,
    /data-(?:dcm|dcmno|dcm-no)=["'](\d{6,12})["']/gi,
  ];
  for (const re of dcmPatterns) {
    for (const m of html.matchAll(re)) {
      if (m[1] && m[1].length >= 6) dcmNos.add(m[1]);
    }
  }
}

/** 목차를 못 읽을 때의 예전 방식: 후보 URL 을 모아 관련도가 가장 높은 문서. */
async function legacyFetchBodyText(rcpNo: string, budget?: WebBudget): Promise<string> {
  const headers = { ...HEADERS };
  const mainUrl = `${BASE}/dsaf001/main.do?rcpNo=${rcpNo}`;
  const mainRes = await fetchWithRetry(mainUrl, { headers }, budget);
  const mainHtml = await readHtml(mainRes);

  const setCookie = mainRes.headers.get("set-cookie");
  if (setCookie) headers["Cookie"] = setCookie.split(";")[0];

  const docUrls = new Set<string>();
  const dcmNos = new Set<string>();
  collectDocPatterns(mainHtml, docUrls, dcmNos);

  for (const dcm of dcmNos) {
    docUrls.add(
      `${BASE}/report/viewer.do?rcpNo=${rcpNo}&dcmNo=${dcm}&eleId=0&offset=0&length=0&dtd=dart3.xsd`,
    );
  }

  if (docUrls.size === 0) {
    throw new Error("본문 URL을 찾을 수 없습니다.");
  }

  // 한꺼번에 던지면 503 이 섞인다 — 2개씩.
  const candidates = [...docUrls].slice(0, 8);
  const texts: string[] = [];
  for (let i = 0; i < candidates.length; i += 2) {
    const batch = await Promise.allSettled(
      candidates.slice(i, i + 2).map(async (docUrl) => {
        const r = await fetchWithRetry(docUrl, { headers: { ...headers, Referer: mainUrl } }, budget);
        return htmlToText(await readHtml(r));
      }),
    );
    for (const r of batch) if (r.status === "fulfilled") texts.push(r.value);
  }

  let bestText = "";
  let bestScore = 0;
  for (const t of texts) {
    if (t.length < 200) continue;
    const score = relevanceScore(t);
    if (score > bestScore) {
      bestScore = score;
      bestText = t;
    }
  }

  if (!bestText || !isRealContent(bestText)) {
    throw new Error("본문 내용을 확인할 수 없습니다.");
  }
  return bestText;
}
