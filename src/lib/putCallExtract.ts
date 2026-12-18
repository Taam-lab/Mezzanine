/**
 * 공시 본문(스크래핑한 텍스트) 에서 풋/콜 옵션 필드를 정규식으로 추출.
 * DART 정형 API에 없는 조항이라 텍스트 파싱 외에는 방법이 없음.
 *
 * 실제 CB/EB 공시(삼보모터스, 에브리봇 등)에서 확인한 패턴 기준:
 *
 * 【조기상환청구권 (풋옵션)】
 *   조기상환청구권 행사 방법 : ...
 *   조기상환청구기간 : YYYY년 MM월 DD일 ~ YYYY년 MM월 DD일
 *   조기상환수익률 : 연 X.X% (또는 "만기수익률과 동일한 이율 연 X.X%")
 *
 * 【매도청구권 (콜옵션)】
 *   매도청구권(Call Option)에 관한 사항
 *   ...
 *   회차  매매대금 지급기일  매매가액
 *   1차   YYYY-MM-DD          전자등록금액의 XXX.XXXX%
 *   2차   YYYY-MM-DD          ...
 *   ...
 *   매도청구권 행사 범위 : ... 발행가액의 30% ...
 *   매매가액 산식: ... 연 X.X%의 이율 ...
 */

export interface PutOptionScheduleRow {
  from: string; // YYYY-MM-DD
  to: string;
}

export interface PutCallExtraction {
  putOptionStartDate?: string;
  putOptionEndDate?: string;
  putOptionRate?: number;
  putOptionSchedule?: string; // JSON-stringified PutOptionScheduleRow[]
  callOptionStartDate?: string;
  callOptionEndDate?: string;
  callOptionRatio?: number;
  callOptionRate?: number;
}

function normalizeDate(y: string, m: string, d: string): string {
  return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
}

/** 텍스트 슬라이스 안의 모든 날짜(YYYY-MM-DD / YYYY.MM.DD / YYYY년 MM월 DD일)를 순서대로 반환 */
function extractAllDates(text: string): string[] {
  const dates: string[] = [];
  const re = /(\d{4})[년\-./\s]{1,3}(\d{1,2})[월\-./\s]{1,3}(\d{1,2})[일]?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const [, y, mo, d] = m;
    const iso = normalizeDate(y, mo, d);
    const mm = parseInt(mo, 10);
    const dd = parseInt(d, 10);
    if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) dates.push(iso);
  }
  return dates;
}

/**
 * "매도청구권" 이나 "Call Option" 이 여러 번 등장할 수 있음 (목차, 요약, 본문).
 * 실제 내용이 있는 위치를 고르기 위해 각 매칭 지점에서 2000자 뒤에 실제 내용 마커
 * (매매대금, 매매가액, 행사가액, N차, 지급기일) 가 있는지 확인.
 * 없으면 다음 매칭으로.
 */
function findCallSectionStart(text: string): number {
  // 매도청구권(EB/CB) / 중도상환청구권(무학 EB) / Call Option 모두 커버.
  const re = /매도청구권|중도상환청구권|Call\s*Option/gi;
  const content = /매매대금|매매가액|매매대금\s*지급|지급\s*기일|행사\s*가액|중도상환|만기\s*\d+개월\s*전|\d\s*차\s+\d{4}/;
  let m: RegExpExecArray | null;
  let bestIdx = -1;
  while ((m = re.exec(text)) !== null) {
    const window = text.slice(m.index, m.index + 3000);
    if (content.test(window)) {
      return m.index;
    }
    if (bestIdx === -1) bestIdx = m.index;
  }
  return bestIdx;
}

// 날짜 한 개: 2027년 12월 23일 / 2027 년 12월 23일 / 2027.12.23 / 2027-12-23
const DATE_SRC = String.raw`(\d{4})\s*[년.\-/]\s*(\d{1,2})\s*[월.\-/]\s*(\d{1,2})\s*일?`;

/** 콜 단락 제목 — 매도청구권(제3자 콜)을 발행회사 조기상환권(Call Option)보다 먼저 본다. */
const CALL_HEADING_PRIMARY = /매도청구권|중도상환청구권/g;
const CALL_HEADING_SECONDARY = /Call\s*Option|콜\s*옵션/gi;

/**
 * 콜 단락만 잘라낸다. 다음 단락(풋옵션 제목, 발행결정 표의 다음 번호 항목,
 * 【 】 제목)에서 끊는다. 예전에는 제목 뒤 2,500자를 통째로 봐서 표의
 * 청약일·납입일·이사회결의일까지 섞여 콜 시작일이 이사회결의일로 잡혔다.
 */
function clipCallWindow(text: string, start: number, maxLen = 4000): string {
  const win = text.slice(start, start + maxLen);
  const SKIP = 25; // 제목 자체(…(Call Option)에 관한 사항)는 건너뛰고 찾는다
  const rest = win.slice(SKIP);
  const boundaries = [
    /\d{1,2}\s*\.\s*(?:합병\s*관련\s*사항|청약일|납입일|대표주관회사|보증기관|이사회\s*결의일)/,
    /\[\s*(?:사채권자의\s*)?조기상환청구권/,
    /(?:사채권자의\s*)?조기상환청구권\s*\(\s*Put/i,
    /【/,
  ];
  let end = win.length;
  for (const re of boundaries) {
    const m = re.exec(rest);
    if (m) end = Math.min(end, m.index + SKIP);
  }
  return win.slice(0, end);
}

const iso = (y: string, m: string, d: string) => normalizeDate(y, m, d);

/**
 * 콜 단락 안의 행사 가능 기간.
 *   "…되는 날(2028년 01월 14일)부터 …되는 날(2029년 01월 14일)까지"
 *   "…경과하는 날인 2028년 01월 13일로부터 …인 2029년 01월 13일까지"
 *   "2027년 12월 4일(당일포함)부터 … 2028년 12월 4일(당일포함)까지"
 *   "(2028년 12월 11일)부터 사채 만기일(2056년 12월 11일, …)의 직전일까지"
 *   "행사기간 : 2027.12.23 ~ 2028.11.23"
 *   회차 표 "1차 2027-10-22 2027-11-21 2027-12-22 …" → 표 전체의 처음~끝
 */
/**
 * "…(A)부터 … (B)까지" 문장. "까지" 마다 그 앞의 시작 표지(부터/로부터/이후)를 뒤에서부터
 * 보고, 표지 바로 앞에 날짜가 붙어 있는 것을 시작일로 삼는다. 그래야
 *   "발행일인 2026.12.02부터 2주가 경과한 날(2026.12.16)로부터 만기 1개월 전(2029.11.02)까지"
 * 에서 시작일이 발행일이 아니라 2026.12.16 으로 잡힌다.
 */
function proseCallPeriod(win: string): [string, string] | null {
  const dateRe = new RegExp(DATE_SRC, "g");
  const datesIn = (s: string) => {
    const out: Array<{ iso: string; start: number; end: number }> = [];
    dateRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = dateRe.exec(s)) !== null) {
      out.push({ iso: iso(m[1], m[2], m[3]), start: m.index, end: m.index + m[0].length });
    }
    return out;
  };
  const untilRe = /까지/g;
  let um: RegExpExecArray | null;
  while ((um = untilRe.exec(win)) !== null) {
    const segStart = Math.max(0, um.index - 400);
    const seg = win.slice(segStart, um.index);
    const markers: RegExpExecArray[] = [];
    const fromRe = /(?:로\s*)?부터|이후/g;
    let fm: RegExpExecArray | null;
    while ((fm = fromRe.exec(seg)) !== null) markers.push(fm);
    for (let i = markers.length - 1; i >= 0; i--) {
      const mk = markers[i];
      const before = datesIn(seg.slice(0, mk.index));
      const startDate = before[before.length - 1];
      if (!startDate) continue;
      const gap = seg.slice(startDate.end, mk.index);
      if (gap.length > 15 || /[\d.]/.test(gap)) continue;
      const afterText = seg.slice(mk.index + mk[0].length);
      if (afterText.length > 250) break;
      const after = datesIn(afterText);
      const endDate = after[after.length - 1];
      if (!endDate) break;
      const tail = afterText.slice(endDate.end);
      if (tail.length > 70 || /\./.test(tail)) break;
      const a = startDate.iso;
      const b = endDate.iso;
      return a <= b ? [a, b] : [b, a];
    }
  }
  return null;
}

function callPeriodInWindow(win: string): [string, string] | null {
  const prose = proseCallPeriod(win);
  if (prose) return prose;
  const tilde = new RegExp(`${DATE_SRC}\\s*[~∼～]\\s*${DATE_SRC}`);
  const tm = tilde.exec(win);
  if (tm) {
    const a = iso(tm[1], tm[2], tm[3]);
    const b = iso(tm[4], tm[5], tm[6]);
    return a <= b ? [a, b] : [b, a];
  }
  // 회차 표: 두 줄 이상일 때만 (한 줄짜리는 다른 표의 조각일 수 있다)
  const rowRe = new RegExp(`(?:제\\s*)?\\d{1,3}\\s*(?:차|회차)\\s+((?:${DATE_SRC}\\s*){2,4})`, "g");
  const rowDates: string[] = [];
  let rows = 0;
  let rm: RegExpExecArray | null;
  while ((rm = rowRe.exec(win)) !== null) {
    rows++;
    rowDates.push(...extractAllDates(rm[1]));
  }
  if (rows >= 2 && rowDates.length >= 2) {
    const sorted = [...rowDates].sort();
    return [sorted[0], sorted[sorted.length - 1]];
  }
  return null;
}

/** "매도청구권(Call Option)에 관한 사항: 해당사항 없음" */
function saysNoCall(win: string): boolean {
  return /^[^.]{0,60}?(?:해당\s*사항\s*(?:이\s*)?없|해당\s*없음|부여되지\s*않|부여되어\s*있지\s*않)/.test(win);
}

/**
 * 콜 행사 기간. 콜 제목이 나오는 곳마다 그 단락만 보고 문장/표 패턴으로 찾는다.
 * found=false 면 이 방식으로는 못 찾은 것 (호출부가 예전 방식으로 대신 찾는다).
 */
function findCallPeriod(text: string): { period: [string, string] | null; none: boolean } {
  let none = false;
  for (const heading of [CALL_HEADING_PRIMARY, CALL_HEADING_SECONDARY]) {
    heading.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = heading.exec(text)) !== null) {
      const win = clipCallWindow(text, m.index);
      const afterHeading = win.replace(/^[^:：)\]]{0,40}[:：)\]]\s*(?:에\s*관한\s*사항\s*[:：\]]?)?/, "");
      if (saysNoCall(afterHeading)) {
        none = true;
        continue;
      }
      const p = callPeriodInWindow(win);
      if (p) return { period: p, none: false };
    }
  }
  return { period: null, none };
}

/**
 * 콜 단락들을 모은다. 발행결정 표의 요약(9-1)과 "기타 투자판단에 참고할 사항"의
 * 세부 조항에 콜이 나뉘어 적히는 경우가 많아서, 비율·수익률은 둘 다 본다.
 */
function collectCallText(text: string): string {
  const parts: string[] = [];
  let lastEnd = -1;
  let total = 0;
  for (const heading of [CALL_HEADING_PRIMARY, CALL_HEADING_SECONDARY]) {
    heading.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = heading.exec(text)) !== null && total < 15000) {
      if (m.index < lastEnd) continue;
      const win = clipCallWindow(text, m.index, 2500);
      parts.push(win);
      total += win.length;
      lastEnd = m.index + win.length;
    }
    if (parts.length) break;
  }
  return parts.join(" \n ");
}

/** 매매대금을 늦게 줄 때의 연체이자·지연손해금 이율(예: 연 복리 12%)은 콜 수익률이 아니다. */
function matchSkippingLateInterest(text: string, re: RegExp): RegExpExecArray | null {
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const ctx = text.slice(Math.max(0, m.index - 150), m.index + m[0].length + 40);
    if (!/연체|지연\s*(?:손해|이자)|지체|취소일|위약|손해배상|지급을\s*지연|지급하지\s*(?:아니한|않은)\s*(?:때|경우)/.test(ctx)) return m;
  }
  return null;
}

/** 정형 API가 못 넘겨준 풋/콜 옵션 필드를 텍스트에서 추출 */
export function extractPutCall(text: string): PutCallExtraction {
  const result: PutCallExtraction = {};

  // ─────────────────────────────────────────────
  // 콜옵션 (매도청구권)
  // ─────────────────────────────────────────────
  // 콜옵션 앵커: "매도청구권 행사/청구기간" 또는 "중도상환청구권" (무학 EB 스타일).
  const callAnchorRe = /매도청구권\s*(?:행사|청구)\s*기간/;
  const callAnchorMatch = callAnchorRe.exec(text);
  const callIdx = callAnchorMatch ? callAnchorMatch.index : findCallSectionStart(text);
  const callPeriod = findCallPeriod(text);
  if (callIdx !== -1 && !callPeriod.none) {
    const callSec = callAnchorMatch
      ? text.slice(callIdx, callIdx + 1500)
      : text.slice(callIdx, callIdx + 2500);

    if (callPeriod.period) {
      // 1순위: 콜 단락 안의 "…부터 …까지" 문장 / "~" 범위 / 회차 표
      [result.callOptionStartDate, result.callOptionEndDate] = callPeriod.period;
    } else {
      // 2순위: 콜 단락(다음 항목 전까지) 안 모든 날짜 sort → min/max.
      // 단락을 자르지 않으면 표의 청약일·이사회결의일이 섞인다.
      const dates = extractAllDates(clipCallWindow(text, callIdx, callAnchorMatch ? 1500 : 2500));
      if (dates.length >= 2) {
        const sorted = [...dates].sort();
        result.callOptionStartDate = sorted[0];
        result.callOptionEndDate = sorted[sorted.length - 1];
      } else if (dates.length === 1) {
        result.callOptionStartDate = dates[0];
      }
    }

    // 콜옵션 비율: "매도청구권 행사 범위 ... 발행가액의 N%"
    const callText = collectCallText(text);
    const ratioMatch =
      callSec.match(/행사\s*(?:가능\s*)?범위[^%]{0,300}?([\d.]+)\s*%/) ??
      callSec.match(/(?:권면총액|발행가액|잔액|원금|사채)[^%]{0,60}?의?\s*([\d.]+)\s*%(?:\s*이내|\s*까지|\s*범위)/) ??
      callSec.match(/행사\s*가능.{0,80}?([\d.]+)\s*%/) ??
      // "발행가액 총액(전자등록총액)의 25%(이하 “매도청구권 행사가능수량”)의 범위 내에서"
      callText.match(/(?:발행가액|전자등록총액|권면총액|원금)[^%]{0,40}?([\d.]+)\s*%\s*(?:\([^)]{0,40}\)\s*)?(?:의\s*)?(?:범위|이내|한도)/) ??
      // "발행가액의 30%를 초과하여 매도청구권을 행사할 수 없다", "원금 기준 50% 를 초과하지 않는 범위"
      callText.match(/([\d.]+)\s*%\s*(?:를|을)?\s*초과하여\s*(?:매도청구권|중도상환청구권|콜\s*옵션|Call)/i) ??
      callText.match(/([\d.]+)\s*%\s*(?:를|을)?\s*초과하지\s*(?:않는|아니하는)\s*범위/);
    if (ratioMatch) {
      const n = parseFloat(ratioMatch[1]);
      if (Number.isFinite(n) && n <= 100) result.callOptionRatio = n;
    }

    // 콜옵션 금리: "연 N.N%의 이율" — 가장 흔한 표현
    const rateMatch =
      callSec.match(/(?:매매가액|산식|가산)[^%]{0,200}?연\s*([\d.]+)\s*%\s*의?\s*(?:이율|가산)/) ??
      callSec.match(/연\s*([\d.]+)\s*%\s*의?\s*이율/) ??
      // "중도상환청구권보장수익률(YTC)인 연 복리 7%"
      callSec.match(/(?:보장\s*수익률|YTC)[^%]{0,40}?연?\s*(?:복리|단리)?\s*([\d.]+)\s*%/) ??
      callSec.match(/(?:이율|이자율)[^%]{0,50}?연?\s*([\d.]+)\s*%/) ??
      callSec.match(/매매가액[^%]{0,300}?연\s*([\d.]+)\s*%/) ??
      // 세부 조항 쪽: "중도상환청구권보장수익률(YTC)인 연 복리 7%",
      // "3개월 단위 연복리 0.1%의 수익률이 보장된", "복리 연 3.0%의 수익률"
      matchSkippingLateInterest(callText, /(?:보장\s*수익[률율]|YTC)[^%]{0,40}?([\d.]+)\s*%/g) ??
      matchSkippingLateInterest(callText, /(?:복리|단리)\s*(?:연\s*)?([\d.]+)\s*%\s*의?\s*(?:수익률|이율|이자율)/g) ??
      matchSkippingLateInterest(callText, /연\s*(?:복리\s*|단리\s*)?([\d.]+)\s*%\s*의?\s*(?:수익률|이율|이자율)/g);
    if (rateMatch) {
      const n = parseFloat(rateMatch[1]);
      if (Number.isFinite(n) && n <= 100) result.callOptionRate = n;
    }
  }

  // ─────────────────────────────────────────────
  // 풋옵션 (조기상환청구권)
  // ─────────────────────────────────────────────
  const putIdx = text.search(/조기상환청구권|조기상환\s*청구\s*기간|Put\s*Option/i);
  // 풋 단락의 머리 부분(첫 콜 단락 전까지). "사채권자는 어떠한 경우에도 중도상환을
  // 요구할 수 없다" 처럼 풋이 없다고 적힌 경우, 뒤쪽 콜 단락 날짜·수익률을 풋으로
  // 잘못 읽지 않도록 이 부분만 보고 판단한다.
  const putHead = (sec: string) => {
    const ci = sec.slice(20).search(/매도청구권|중도상환청구권|Call\s*Option|콜\s*옵션/i);
    return ci === -1 ? sec.slice(0, 1500) : sec.slice(0, ci + 20);
  };
  const putSecProbe = putIdx === -1 ? "" : text.slice(putIdx, putIdx + 5000);
  const putHeadProbe = putHead(putSecProbe);
  const noPut =
    putIdx !== -1 &&
    extractAllDates(putHeadProbe).length === 0 &&
    !/\d+\s*(?:개월|년)/.test(putHeadProbe) &&
    /(?:요구|청구)\s*할\s*수\s*없|해당\s*사항\s*(?:이\s*)?없|없음|(?:이|은|는)\s*없다/.test(putHeadProbe);
  if (putIdx !== -1 && !noPut) {
    // 5000자 넉넉히 스캔 (풋옵션 표는 만기까지 회차가 이어져 여러 페이지 걸침).
    // 근처 다른 표(이자지급, 매도청구권)에서 잘못 잡히는 행은 아래에서 outlier 로 제거.
    const putSec = putSecProbe;

    // 1순위: 표 행 패턴 "N차 <From date> <To date>"
    //   회차 표기: 1차 / 10차 / 100차 / 제1회 / 제N차 / N회차 등 다양한 변형 커버.
    const rowRe = /(?:제\s*)?(?:\d{1,3})\s*(?:차|회차|회)\D{0,20}(\d{4})[년\-./\s]{1,3}(\d{1,2})[월\-./\s]{1,3}(\d{1,2})[일]?[\s\S]{1,40}?(\d{4})[년\-./\s]{1,3}(\d{1,2})[월\-./\s]{1,3}(\d{1,2})[일]?/g;
    let rows: Array<{ from: string; to: string }> = [];
    let rm: RegExpExecArray | null;
    while ((rm = rowRe.exec(putSec)) !== null) {
      const from = normalizeDate(rm[1], rm[2], rm[3]);
      const to = normalizeDate(rm[4], rm[5], rm[6]);
      // 풋옵션 행사기간은 통상 ≤30일. 45일 초과 → 근처 이자지급 표(3개월 짜리)를
      // 잘못 매칭한 것이므로 폐기. 또한 뒤집힌 값(from>to)이나 to-from > 1년도 제외.
      const fromMs = new Date(from).getTime();
      const toMs = new Date(to).getTime();
      if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) continue;
      const days = Math.round((toMs - fromMs) / (1000 * 60 * 60 * 24));
      if (days < 0 || days > 45) continue;
      rows.push({ from, to });
    }
    // Cadence 기반 클러스터링:
    //   진짜 풋옵션 회차는 quarterly (~90일) 간격. 정렬한 뒤 successive gap 이
    //   [60, 120]일 범위 안에 있는 연속 구간을 그룹으로 묶고, 가장 큰 그룹만 남김.
    //   → 마이크로디지탈 케이스: 이자표 5행 (quarterly) + 실제 풋 12행 (quarterly)
    //     사이의 gap 이 30일이라 max-gap 로직으로는 못 잡음. 이 짧은 gap 이 두 표의
    //     경계라는 걸 여기서 감지.
    if (rows.length >= 4) {
      const sortedRows = [...rows].sort((a, b) => a.from.localeCompare(b.from));
      const dayMs = 24 * 60 * 60 * 1000;
      const dates = sortedRows.map((r) => new Date(r.from).getTime());
      const groups: number[][] = [];
      let current: number[] = [0];
      for (let i = 1; i < dates.length; i++) {
        const gapDays = Math.round((dates[i] - dates[i - 1]) / dayMs);
        // 60~120일: quarterly 허용 범위 (2월 짧은달 포함 89일 ~ 3월 92일 커버).
        // 그 외 gap 은 표 경계로 판단.
        if (gapDays >= 60 && gapDays <= 120) {
          current.push(i);
        } else {
          groups.push(current);
          current = [i];
        }
      }
      groups.push(current);
      // 가장 큰 그룹만 유지. 동률이면 뒤쪽 (미래) 그룹 우선 — 이자표는 통상 앞에 오고
      // 풋옵션은 뒤에 오므로 tiebreak 로 뒤 유리.
      groups.sort((a, b) =>
        b.length !== a.length ? b.length - a.length : b[0] - a[0],
      );
      const keep = new Set(groups[0]);
      rows = sortedRows.filter((_, i) => keep.has(i));
    }

    // 대안 표 형식: "지급일 FROM TO {전자등록금액|N.NNN%}" 3열 (SK케미칼/무학 EB 스타일).
    // 3개 연속 날짜 뒤에 마커 (전자등록금액/권면총액/사채원금/사채금액) 또는 백분율 이 오는 패턴.
    if (rows.length === 0) {
      const threeColRe =
        /(\d{4})[년\-./\s]{1,3}(\d{1,2})[월\-./\s]{1,3}(\d{1,2})[일]?\s+(\d{4})[년\-./\s]{1,3}(\d{1,2})[월\-./\s]{1,3}(\d{1,2})[일]?\s+(\d{4})[년\-./\s]{1,3}(\d{1,2})[월\-./\s]{1,3}(\d{1,2})[일]?\s*(?:전자등록금액|권면총액|사채원금|사채금액|[\d.]+\s*%)/g;
      let m: RegExpExecArray | null;
      while ((m = threeColRe.exec(putSec)) !== null) {
        const from = normalizeDate(m[4], m[5], m[6]);
        const to = normalizeDate(m[7], m[8], m[9]);
        const fromMs = new Date(from).getTime();
        const toMs = new Date(to).getTime();
        if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) continue;
        const days = Math.round((toMs - fromMs) / (1000 * 60 * 60 * 24));
        if (days < 0 || days > 45) continue;
        rows.push({ from, to });
      }
    }

    if (rows.length > 0) {
      result.putOptionStartDate = rows[0].from;
      result.putOptionEndDate = rows[rows.length - 1].to;
      result.putOptionSchedule = JSON.stringify(rows);
    } else {
      // 2순위 폴백: 표 매칭 실패 시 "조기상환청구권 행사기간" 앵커부터 좁게 스캔.
      // 콜 옵션과 대칭 구조 — 앵커 뒤 1500자 안 날짜를 sort 후 min/max.
      const putAnchorRe = /조기상환청구권\s*(?:행사|청구)\s*기간|조기상환\s*청구\s*기간/;
      const putAnchorMatch = putAnchorRe.exec(putSec);
      const scanStart = putAnchorMatch
        ? putAnchorMatch.index + putAnchorMatch[0].length
        : 0;
      const nextSecRel = putSec
        .slice(scanStart)
        .search(/\d{1,2}\.\s*(?:매도|콜|기타|이자|원금|납입)|\[\s*(?:발행회사의\s*)?(?:매도청구권|중도상환청구권|조기상환권)|매도청구권\s*\(\s*Call/i);
      const scanEnd =
        nextSecRel === -1
          ? Math.min(putSec.length, scanStart + 1500)
          : Math.min(scanStart + nextSecRel, scanStart + 1500);
      const trimmed = putSec.slice(scanStart, scanEnd);
      const dates = extractAllDates(trimmed).sort();
      if (dates.length >= 1) result.putOptionStartDate = dates[0];
      if (dates.length >= 2) result.putOptionEndDate = dates[dates.length - 1];
    }

    // 풋옵션 수익률: "조기상환 수익률은 연 N.N%", "조기상환이자율: 연복리 N%",
    // "연 N%(3개월 단위 복리계산) 조기상환수익률" 처럼 '조기상환'이 붙은 표현은 풋 단락
    // 어디서든 믿는다(세부 조건이 콜 단락 뒤에 나오는 공시가 있다). 수식어 없는
    // "보장수익률"·"연 N%의 이율"은 콜 단락의 "중도상환청구권보장수익률(YTC) 7%"·
    // "매매가액 … 연 4%의 이율"과 헷갈리므로 첫 콜 단락 전까지만 본다.
    const putRateHead = putHead(putSec);
    const rateMatch =
      putSec.match(/조기\s*상환\s*(?:수익[률율]|이자율|이율)[^%]{0,60}?([\d.]+)\s*%/) ??
      putSec.match(/연\s*(?:복리\s*|단리\s*)?([\d.]+)\s*%\s*(?:\([^)]{0,30}\)\s*)?(?:의\s*)?조기\s*상환\s*(?:수익[률율]|이자율|이율)/) ??
      putRateHead.match(/보장\s*수익[률율][^%]{0,60}?([\d.]+)\s*%/) ??
      putRateHead.match(/연\s*([\d.]+)\s*%\s*의?\s*(?:수익률|이율|이자율)/);
    if (rateMatch) {
      const n = parseFloat(rateMatch[1]);
      if (Number.isFinite(n) && n <= 100) result.putOptionRate = n;
    }
  }

  return result;
}
