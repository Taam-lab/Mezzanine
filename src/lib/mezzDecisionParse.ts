/**
 * 주요사항보고서(전환사채권·신주인수권부사채권·교환사채권 발행결정) 본문 표 파서.
 *
 * DART 정형 API(cvbdIsDecsn 등)가 비어 있거나 정정 전 값을 줄 때 쓰는 원본이다.
 * 이 표는 거래소 서식이라 회사마다 항목 이름이 같다. 다만 번호(2-1/2-2, 11/12)와
 * 칸 합치기(rowspan/colspan)가 서식 개정마다 달라서, 칸 위치가 아니라 항목 이름으로
 * 찾는다.
 *
 * 표를 2차원 격자로 펼치면 한 줄이 "상위 항목 > 하위 항목 > 값" 이 된다:
 *   9. 교환에 관한 사항 > 교환대상 > 종류 > 가온전선(주) 기명식 보통주
 *   9. 전환에 관한 사항 > 전환청구기간 > 시작일 > 2027년 12월 23일
 * 마지막 칸을 값, 앞의 칸들을 라벨 경로로 보고 이름으로 찾는다.
 */

export interface DecisionTableRow {
  labels: string[];
  value: string;
  /** 줄의 모든 칸 (회차처럼 한 줄에 라벨·값이 여러 번 나오는 경우용) */
  cells: string[];
}

export interface ParsedDecisionBody {
  seriesNumber?: number;
  bondKind?: string;
  issueAmount?: number;
  couponRate?: number;
  ytm?: number;
  maturityDate?: string;
  /** 전환·행사·교환 비율 (%) */
  conversionRatio?: number;
  /** 전환가액·행사가액·교환가액 (원/주) */
  conversionPrice?: number;
  /** 시가하락에 따른 조정 최저 조정가액 (원) */
  minConversionPrice?: number;
  conversionStartDate?: string;
  conversionEndDate?: string;
  /** 전환·행사로 발행할 주식 또는 교환대상의 "종류" 칸 */
  targetStockKind?: string;
  targetShareCount?: number;
  subscriptionDate?: string;
  paymentDate?: string;
  boardDate?: string;
}

function cellText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, " ")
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

const spanOf = (attrs: string, name: "rowspan" | "colspan"): number => {
  const m = attrs.match(new RegExp(`${name}\\s*=\\s*['"]?(\\d+)`, "i"));
  const n = m ? parseInt(m[1], 10) : 1;
  return Number.isFinite(n) && n > 0 ? Math.min(n, 50) : 1;
};

/** 모든 표를 rowspan/colspan 을 펼친 줄 목록으로. */
export function parseDecisionTableRows(html: string): DecisionTableRow[] {
  const out: DecisionTableRow[] = [];
  const tables = html.match(/<table[\s\S]*?<\/table>/gi) ?? [];
  for (const table of tables) {
    // 격자: grid[r][c] = 칸 id. 위 줄의 rowspan 이 아래 줄 자리를 차지한다.
    const grid: number[][] = [];
    const texts: string[] = [];
    const rows = table.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) ?? [];
    rows.forEach((rowHtml, r) => {
      grid[r] = grid[r] ?? [];
      let c = 0;
      const cellRe = /<t[dh]([^>]*)>([\s\S]*?)<\/t[dh]>/gi;
      let m: RegExpExecArray | null;
      while ((m = cellRe.exec(rowHtml)) !== null) {
        while (grid[r][c] !== undefined) c++;
        const id = texts.length;
        texts.push(cellText(m[2]));
        const rs = spanOf(m[1], "rowspan");
        const cs = spanOf(m[1], "colspan");
        for (let dr = 0; dr < rs; dr++) {
          grid[r + dr] = grid[r + dr] ?? [];
          for (let dc = 0; dc < cs; dc++) grid[r + dr][c + dc] = id;
        }
        c += cs;
      }
    });
    for (let r = 0; r < rows.length; r++) {
      const ids: number[] = [];
      for (const id of grid[r] ?? []) {
        if (id !== undefined && ids[ids.length - 1] !== id && !ids.includes(id)) ids.push(id);
      }
      const cells = ids.map((id) => texts[id]).filter((t) => t !== "");
      if (cells.length < 2) continue;
      out.push({ labels: cells.slice(0, -1), value: cells[cells.length - 1], cells });
    }
  }
  return out;
}

function toNumber(v: string | undefined): number | undefined {
  if (!v) return undefined;
  const s = v.replace(/,/g, "").trim();
  if (!s || /^[-–—]+$/.test(s)) return undefined;
  const m = s.match(/-?\d+(?:\.\d+)?/);
  if (!m) return undefined;
  const n = parseFloat(m[0]);
  return Number.isFinite(n) ? n : undefined;
}

export function toIsoDate(v: string | undefined): string | undefined {
  if (!v) return undefined;
  const m = v.match(/(\d{4})\s*[년.\-/]\s*(\d{1,2})\s*[월.\-/]\s*(\d{1,2})/);
  if (!m) return undefined;
  const [, y, mo, d] = m;
  const mm = parseInt(mo, 10);
  const dd = parseInt(d, 10);
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return undefined;
  return `${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}`;
}

const norm = (s: string) => s.replace(/\s+/g, "");

/**
 * 라벨 경로가 조건에 맞는 첫 줄의 값.
 * - last: 마지막 라벨(값 바로 앞 칸)에 대한 조건
 * - any: 라벨 경로 어딘가에 대한 조건 (상위 항목)
 * - not: 라벨 경로 어디에도 있으면 안 되는 것
 */
function findValue(
  rows: DecisionTableRow[],
  opts: { last: RegExp; any?: RegExp; not?: RegExp },
): string | undefined {
  for (const row of rows) {
    if (row.labels.length === 0) continue;
    const last = norm(row.labels[row.labels.length - 1]);
    const path = norm(row.labels.join(">"));
    if (!opts.last.test(last)) continue;
    if (opts.any && !opts.any.test(path)) continue;
    if (opts.not && opts.not.test(path)) continue;
    const v = row.value.trim();
    if (!v || /^[-–—]+$/.test(v)) return undefined;
    return v;
  }
  return undefined;
}

/** 발행결정 본문 HTML → 발행조건. 못 읽은 항목은 비워 둔다. */
export function parseDecisionBody(html: string): ParsedDecisionBody {
  const rows = parseDecisionTableRows(html);
  const out: ParsedDecisionBody = {};

  // 1. 사채의 종류 | 회차 | 34 | 종류 | 무기명식 ...
  const kindRow = rows.find((r) => /사채의종류/.test(norm(r.cells[0] ?? "")));
  if (kindRow) {
    const i = kindRow.cells.findIndex((c) => norm(c) === "회차");
    if (i !== -1) out.seriesNumber = toNumber(kindRow.cells[i + 1]);
    const k = kindRow.cells.findIndex((c, idx) => idx > 0 && norm(c) === "종류");
    if (k !== -1 && kindRow.cells[k + 1]) out.bondKind = kindRow.cells[k + 1];
    if (out.seriesNumber === undefined) {
      // "제8회 무기명식 ..." 처럼 종류 칸에만 회차가 적힌 서식
      const m = (out.bondKind ?? "").match(/제\s*(\d+)\s*회/);
      if (m) out.seriesNumber = parseInt(m[1], 10);
    }
  }

  out.issueAmount = toNumber(
    findValue(rows, { last: /사채의권면.*총액|권면\(전자등록\)총액\(원\)|^권면총액/, not: /해외|통화단위/ }),
  );
  out.couponRate = toNumber(findValue(rows, { last: /표면이자율/ }));
  out.ytm = toNumber(findValue(rows, { last: /만기이자율/ }));
  out.maturityDate = toIsoDate(findValue(rows, { last: /사채만기일$/ }));

  out.conversionRatio = toNumber(findValue(rows, { last: /^(?:전환|행사|교환)비율/ }));
  out.conversionPrice = toNumber(
    findValue(rows, { last: /^(?:전환|행사|교환)가액\(원\/주\)$/ }),
  );
  out.minConversionPrice = toNumber(
    findValue(rows, { last: /^최저조정가액\(원\)$/, any: /시가하락/ }),
  );

  const period = /(?:전환청구|권리행사|교환청구|행사청구)기간/;
  out.conversionStartDate = toIsoDate(findValue(rows, { last: /^시작일$/, any: period }));
  out.conversionEndDate = toIsoDate(findValue(rows, { last: /^종료일$/, any: period }));

  const target = /발행할주식|교환대상/;
  out.targetStockKind = findValue(rows, { last: /^종류$/, any: target });
  out.targetShareCount = toNumber(findValue(rows, { last: /^주식수$/, any: target }));

  out.subscriptionDate = toIsoDate(findValue(rows, { last: /(?:^|\.)청약일$/ }));
  out.paymentDate = toIsoDate(findValue(rows, { last: /(?:^|\.)납입일$/ }));
  out.boardDate = toIsoDate(findValue(rows, { last: /이사회결의일/ }));

  for (const k of Object.keys(out) as Array<keyof ParsedDecisionBody>) {
    if (out[k] === undefined) delete out[k];
  }
  return out;
}

// 영문 약자를 한글로 풀어 쓴 상호 (등기 상호) → 거래소 종목명 표기
const LATIN_PREFIXES: Array<[RegExp, string]> = [
  [/^에이치디/, "HD"],
  [/^에이치엘/, "HL"],
  [/^에이치케이/, "HK"],
  [/^에스케이/, "SK"],
  [/^에스디/, "SD"],
  [/^엘에스/, "LS"],
  [/^엘지/, "LG"],
  [/^케이씨씨/, "KCC"],
  [/^케이씨/, "KC"],
  [/^케이지/, "KG"],
  [/^케이티앤지/, "KT&G"],
  [/^케이티/, "KT"],
  [/^케이비/, "KB"],
  [/^씨제이/, "CJ"],
  [/^지에스/, "GS"],
  [/^디비/, "DB"],
  [/^비지에프/, "BGF"],
  [/^에이제이/, "AJ"],
  [/^오씨아이/, "OCI"],
  [/^에프앤에프/, "F&F"],
  [/^엔에이치엔/, "NHN"],
  [/^엠에스/, "MS"],
];

/** 등기 상호가 영문 약자를 한글로 쓴 경우의 거래소식 표기 후보. 없으면 null. */
export function latinizedCompanyName(name: string): string | null {
  for (const [re, latin] of LATIN_PREFIXES) {
    if (re.test(name)) return name.replace(re, latin);
  }
  return null;
}

/**
 * "종류" 칸 → 회사명.
 *   가온전선(주) 기명식 보통주                    → 가온전선
 *   에이치디현대마린솔루션 주식회사 기명식 보통주  → 에이치디현대마린솔루션
 *   발행회사가 보유한 "하나마이크론 주식회사" 기명식 보통주 → 하나마이크론
 *   코오롱티슈진(주) KDR                          → 코오롱티슈진
 * 자기주식·당사 주식처럼 회사명이 없으면 null (발행회사 자신으로 본다).
 */
export function companyNameFromStockKind(kind: string | undefined): string | null {
  if (!kind) return null;
  let s = kind.replace(/\s+/g, " ").trim();
  const quoted = s.match(/["“”'‘’]([^"“”'‘’]{2,})["“”'‘’]/);
  if (quoted) s = quoted[1];
  s = s
    .replace(/^.*?(?:보유한|보유하고\s*있는|소유한)\s*/, "")
    .replace(/\s*(?:무기명식|기명식|보통주식?|우선주식?|종류주식?|상환전환우선주|전환우선주|주권|주식|KDR|DR|ADR|GDR)(?:\s.*)?$/i, "")
    .replace(/\(주\)|㈜|주식회사/g, "")
    .replace(/[,()]+$/, "")
    // "주식회사 무학 발행 기명식 보통주(자기주식)" → "무학"
    .replace(/\s*(?:이|가|에서)?\s*발행(?:한)?$/, "")
    .trim();
  if (!s || /^(?:당사|자기|발행회사|회사|자사)/.test(s) || s.length < 2) return null;
  return s;
}
