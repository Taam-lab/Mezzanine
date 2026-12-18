/**
 * 발행결정 본문 텍스트에서 풋옵션(조기상환청구권) 회차표를 읽는다.
 *
 * 예전 방식은 "조기상환청구권" 첫 등장 뒤 5,000자 안에서 날짜 두세 개가 붙은 줄을
 * 아무거나 잡았다. 그래서
 *   - 바로 뒤의 매도청구권(콜) 회차표 행이 풋 스케줄에 섞이고,
 *   - "구분 | 청구기간 FROM | TO | 조기상환일 | 조기상환율" 표에서 TO~조기상환일을
 *     청구기간으로 읽었으며 (펨트론 2025.04.09: 2027-03-12~04-11 ← 실제 02-10~03-12),
 *   - 행 순서가 뒤섞였다.
 *
 * 여기서는
 *   1. 본문의 날짜를 모두 찾아, 사이에 숫자 없이 "~", "부터", 짧은 라벨만 있는 날짜끼리
 *      한 행(셀 묶음)으로 묶는다.
 *   2. 같은 칸 수의 행이 "100% 2", "2차" 처럼 짧은 간격으로 이어지면 한 표로 본다.
 *   3. 표 머리글에서 처음 나온 키워드로 풋/콜/기타 표를 가른다(없으면 직전 문단에서
 *      가장 가까운 키워드). "구분 조기상환 청구기간 조기상환일" → 풋,
 *      "구분 매도청구권 행사기간 매매대금 지급기일"·"구분 콜옵션 청구기간 조기상환일" → 콜,
 *      청약·이자지급·전환청구기간 → 기타.
 *   4. 풋 표의 어느 두 칸이 청구기간인지는 날짜로 정한다: 시작~끝이 0~70일이고
 *      나머지 칸(조기상환일)이 그 뒤에 오는 조합. 열 순서가
 *      [FROM, TO, 조기상환일] 이든 [조기상환일, FROM, TO] 든 같은 답이 나온다.
 *   5. 조기상환일만 있는 표는 "조기상환일로부터 60일 전부터 30일 전까지" 문장으로
 *      청구기간을 계산한다.
 *
 * 회귀 시험: putScheduleTables.test.mts (npm test). 새 양식이 틀리게 읽히면 그 공시의
 * 표 앞뒤를 잘라 시험에 넣고 고친다.
 */

export interface ScheduleWindow {
  from: string; // YYYY-MM-DD
  to: string;
}

interface DateTok {
  iso: string;
  day: number; // UTC 기준 일 번호
  start: number;
  end: number;
}

interface Row {
  dates: DateTok[];
  start: number;
  end: number;
}

export interface DateTable {
  rows: Row[];
  start: number;
  end: number;
  kind: "put" | "call" | "other";
  /** 표 머리글 키워드로 종류를 정했는지(아니면 앞 문단의 가장 가까운 키워드로 추정). */
  byHeader: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_WINDOW_DAYS = 70;

// 2027-04-11 / 2027.04.11 / 2027년 4월 11일 / '27.04.11
const DATE_RE =
  /(?<!\d)(?:((?:19|20)\d{2})|['’‘`]\s*(\d{2}))\s*[년.\-/]\s*(\d{1,2})\s*[월.\-/]\s*(\d{1,2})(?!\d)\s*(?:일|\.(?!\d))?/g;

function findDates(text: string): DateTok[] {
  const out: DateTok[] = [];
  DATE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = DATE_RE.exec(text)) !== null) {
    const y = m[1] ? +m[1] : 2000 + +m[2];
    const mo = +m[3];
    const d = +m[4];
    if (mo < 1 || mo > 12 || d < 1 || d > 31) continue;
    const ms = Date.UTC(y, mo - 1, d);
    // 2월 30일 같은 날짜는 버린다
    if (new Date(ms).getUTCDate() !== d) continue;
    out.push({
      iso: `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`,
      day: Math.round(ms / DAY_MS),
      start: m.index,
      end: m.index + m[0].length,
    });
  }
  return out;
}

/** 한 행 안의 날짜 사이: "~", "부터", "(수)", "까지, 조기상환일:" 처럼 숫자 없는 짧은 글. */
function joinsCells(gap: string): boolean {
  return gap.length <= 16 && !/\d/.test(gap) && !/다\s*\./.test(gap);
}

/** 표의 행과 행 사이: "100% 2", "101.0037% 2차", "전자등록금액의 100% 제2회" 정도. */
function joinsRows(gap: string): boolean {
  if (gap.length > 80) return false;
  // 문장 끝, "(2)"·"②"·"11. 납입일" 같은 항목 번호가 끼면 표가 끝난 것이다.
  if (/다\s*\.|\(\s*\d{1,2}\s*\)|[①-⑳]|(?:^|\s)\d{1,2}\s*\.\s*[가-힣]/.test(gap)) return false;
  const hangul = gap.match(/[가-힣]/g)?.length ?? 0;
  return hangul <= 20;
}

function groupRows(text: string, dates: DateTok[]): Row[] {
  const rows: Row[] = [];
  for (const t of dates) {
    const last = rows[rows.length - 1];
    if (last && joinsCells(text.slice(last.end, t.start))) {
      last.dates.push(t);
      last.end = t.end;
    } else {
      rows.push({ dates: [t], start: t.start, end: t.end });
    }
  }
  // 날짜가 다섯 개 이상 붙어 있으면 한 행이 아니다.
  //  - 계속 커지는 날짜 나열("조기상환지급일: 2025.4.24, 2025.5.24, …")은 날짜 하나씩의 목록.
  //  - 구분·비율 칸 없이 "상환일 FROM TO 상환일 FROM TO …" 처럼 같은 모양이 반복되면 k칸씩.
  const out: Row[] = [];
  for (const r of rows) {
    if (r.dates.length < 5) {
      out.push(r);
      continue;
    }
    const increasing = r.dates.every((d, i) => i === 0 || d.day > r.dates[i - 1].day);
    const split = increasing ? null : splitRepeated(r.dates);
    if (split) out.push(...split);
    else out.push(...r.dates.map((d) => ({ dates: [d], start: d.start, end: d.end })));
  }
  return out;
}

function shape(ds: DateTok[]): string {
  return ds
    .map((d, i) => ({ d: d.day, i }))
    .sort((a, b) => a.d - b.d || a.i - b.i)
    .map((x) => x.i)
    .join(",");
}

function splitRepeated(ds: DateTok[]): Row[] | null {
  for (const k of [3, 2]) {
    if (ds.length % k !== 0) continue;
    const chunks: DateTok[][] = [];
    for (let i = 0; i < ds.length; i += k) chunks.push(ds.slice(i, i + k));
    const s0 = shape(chunks[0]);
    const ok = chunks.every((c, i) => {
      const span = Math.max(...c.map((d) => d.day)) - Math.min(...c.map((d) => d.day));
      if (shape(c) !== s0 || span > 150) return false;
      return i === 0 || c[0].day > chunks[i - 1][0].day;
    });
    if (ok) {
      return chunks.map((c) => ({ dates: c, start: c[0].start, end: c[c.length - 1].end }));
    }
  }
  return null;
}

// 표 종류를 가르는 키워드.
const PUT_KW =
  /조기\s*상환\s*(?:청구|일|율|수익|지급|금액|기간|기일|스케[줄쥴]|일정)|Put\s*Option|풋\s*옵션/gi;
const CALL_KW =
  /매도\s*청구|매매\s*(?:대금|가액|완결)|Call\s*Option|콜\s*옵션|중도\s*상환\s*청구|매수\s*청구/gi;
const OTHER_KW =
  /이자\s*(?:지급|율|계산)|원금\s*(?:분할\s*)?상환\s*(?:일|금액|방법)|분할\s*상환|전환\s*청구\s*기간|권리\s*행사\s*기간|교환\s*청구\s*기간|행사\s*가액\s*조정|가능\s*기간|미상환\s*사채|차입\s*(?:일|금)|청약|납입|공모|배정|상장/g;

function firstIndexOf(re: RegExp, s: string): number {
  re.lastIndex = 0;
  const m = re.exec(s);
  return m ? m.index : -1;
}

function lastIndexOf(re: RegExp, s: string): number {
  re.lastIndex = 0;
  let last = -1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) last = m.index + m[0].length;
  return last;
}

/**
 * 표 종류.
 *  1. 머리글(표 바로 앞 문장이 끝난 뒤의 글)에서 처음 나온 키워드. 표의 첫 칸 제목이
 *     표의 주제다: "구분 콜옵션 청구기간 조기상환일 조기상환율" 은 콜 표,
 *     "구분 조기상환 청구기간 조기상환일 조기상환율" 은 풋 표.
 *  2. 머리글에 키워드가 없으면 앞 1,500자 안에서 가장 가까이 나온 키워드.
 */
function classify(text: string, start: number): Pick<DateTable, "kind" | "byHeader"> {
  // 머리글은 직전 문장 끝이나 직전 날짜(다른 표·문단의 끝) 뒤부터.
  const near = text.slice(Math.max(0, start - 300), start);
  let cut = 0;
  for (const m of near.matchAll(/다\s*\.|니다|\.\s*\(\d{1,2}\)|(?:19|20)\d{2}\s*[년.\-/]\s*\d{1,2}\s*[월.\-/]\s*\d{1,2}\s*일?/g)) {
    cut = m.index! + m[0].length;
  }
  const header = near.slice(cut);
  const firsts = [
    { kind: "put" as const, i: firstIndexOf(PUT_KW, header) },
    { kind: "call" as const, i: firstIndexOf(CALL_KW, header) },
    { kind: "other" as const, i: firstIndexOf(OTHER_KW, header) },
  ].filter((x) => x.i !== -1);
  if (firsts.length) return { kind: firsts.sort((a, b) => a.i - b.i)[0].kind, byHeader: true };

  const before = text.slice(Math.max(0, start - 1500), start);
  const put = lastIndexOf(PUT_KW, before);
  const call = lastIndexOf(CALL_KW, before);
  const other = lastIndexOf(OTHER_KW, before);
  const best = Math.max(put, call, other);
  const kind = best === -1 ? "other" : best === put ? "put" : best === call ? "call" : "other";
  return { kind, byHeader: false };
}

/** 본문의 날짜 표(같은 칸 수 행이 이어진 묶음)와 종류. */
export function findDateTables(text: string): DateTable[] {
  const rows = groupRows(text, findDates(text));
  const tables: DateTable[] = [];
  let cur: Row[] = [];
  const flush = () => {
    if (cur.length === 0) return;
    const k = cur[0].dates.length;
    // 날짜 한 칸짜리 "행"은 세 줄 이상 이어질 때만 표(조기상환일 목록 등)로 본다.
    if (k >= 2 || cur.length >= 3) {
      tables.push({
        rows: cur,
        start: cur[0].start,
        end: cur[cur.length - 1].end,
        ...classify(text, cur[0].start),
      });
    }
    cur = [];
  };
  for (const r of rows) {
    const prev = cur[cur.length - 1];
    if (prev && prev.dates.length === r.dates.length && joinsRows(text.slice(prev.end, r.start))) {
      cur.push(r);
    } else {
      flush();
      cur = [r];
    }
  }
  flush();
  return tables;
}

/**
 * 청구기간 두 칸 고르기. 시작~끝이 0~MAX_WINDOW_DAYS 이고 나머지 칸(조기상환일·지급일)이
 * 끝 날짜 이후인 행이 가장 많은 조합, 그다음 시작~끝만 맞는 행 수, 붙어 있는 칸 순.
 * 첫 행 연도 오타(2025-07-25 | 2024-08-25 | 2025-09-25) 하나 때문에 엉뚱한 두 칸
 * (FROM~조기상환일)이 뽑히지 않도록 "나머지 칸이 뒤에 온다"를 먼저 본다.
 */
function pickWindowColumns(rows: Row[]): [number, number] | null {
  const k = rows[0].dates.length;
  let best: { i: number; j: number; key: number[] } | null = null;
  for (let i = 0; i < k; i++) {
    for (let j = i + 1; j < k; j++) {
      let valid = 0;
      let fit = 0;
      for (const r of rows) {
        const span = r.dates[j].day - r.dates[i].day;
        if (span < 0 || span > MAX_WINDOW_DAYS) continue;
        valid++;
        if (k === 2 || r.dates.some((d, c) => c !== i && c !== j && d.day >= r.dates[j].day)) fit++;
      }
      const key = [fit, valid, j === i + 1 ? 1 : 0, -i];
      if (!best || compareKeys(key, best.key) > 0) best = { i, j, key };
    }
  }
  if (!best || best.key[1] * 2 < rows.length || best.key[1] === 0) return null;
  return [best.i, best.j];
}

/** 시작·끝 중 하나의 연도만 틀린 행(공시 오타)을 연도를 맞춰 살린다. */
function fixYearTypo(from: DateTok, to: DateTok, pay: DateTok | undefined): [string, string] | null {
  const withYear = (t: DateTok, y: number) => {
    const iso = `${y}${t.iso.slice(4)}`;
    const ms = Date.parse(`${iso}T00:00:00Z`);
    return Number.isFinite(ms) ? { iso, day: Math.round(ms / DAY_MS) } : null;
  };
  const fy = +from.iso.slice(0, 4);
  const ty = +to.iso.slice(0, 4);
  const tries: Array<[{ iso: string; day: number } | null, { iso: string; day: number } | null]> = [
    [from, withYear(to, fy)],
    [from, withYear(to, fy + 1)],
    [withYear(from, ty), to],
    [withYear(from, ty - 1), to],
  ];
  for (const [f, t] of tries) {
    if (!f || !t) continue;
    const span = t.day - f.day;
    if (span < 0 || span > MAX_WINDOW_DAYS) continue;
    if (pay && pay.day < t.day) continue;
    return [f.iso, t.iso];
  }
  return null;
}

function compareKeys(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

function isoFromDay(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

interface ClaimOffsets {
  unit: "day" | "month";
  from: number; // 조기상환일 몇 일(개월) 전부터
  to: number; // 몇 일(개월) 전까지
}

/**
 * 청구기간 문장: "조기상환일로부터 60일전부터 30일전까지", "각 조기상환기일 전 60일
 * 이후부터 조기상환기일 전 30일까지", "조기상환일로부터 2개월 전부터 1개월 전까지".
 * 영업일 기준("25영업일전부터")은 휴일을 몰라 계산하지 않는다. 매도청구권 행사기간
 * ("매매대금 지급기일의 30일전부터 20일전까지")을 잘못 쓰지 않도록 앞 글이 조기상환
 * 이야기인 문장만 본다.
 */
function claimOffsets(text: string): ClaimOffsets | null {
  const re =
    /(전\s*)?(\d{1,3})\s*(영업일|일|개월)\s*(전(?:일)?)?\s*(?:이후\s*)?(?:부터|로부터|에서)\s*([^.\d]{0,30}?)(전\s*)?(\d{1,3})\s*(영업일|일|개월)\s*(전(?:일)?)?\s*(?:이내\s*)?까지/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const [, pre1, a, u1, post1, , pre2, b, u2, post2] = m;
    if (!(pre1 || post1) || !(pre2 || post2)) continue;
    if (u1 !== u2 || u1 === "영업일") continue;
    const before = text.slice(Math.max(0, m.index - 80), m.index);
    if (!/조기\s*상환/.test(before) || /매도\s*청구|매매\s*대금|콜\s*옵션|Call/i.test(before)) continue;
    const unit = u1 === "개월" ? "month" : "day";
    const from = +a;
    const to = +b;
    const spanDays = unit === "month" ? (from - to) * 31 : from - to;
    if (from > to && spanDays <= MAX_WINDOW_DAYS) return { unit, from, to };
  }
  return null;
}

function shiftBack(day: number, n: number, unit: ClaimOffsets["unit"]): string {
  if (unit === "day") return isoFromDay(day - n);
  const d = new Date(day * DAY_MS);
  const y = d.getUTCFullYear();
  const mo = d.getUTCMonth() - n;
  const last = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, mo, Math.min(d.getUTCDate(), last))).toISOString().slice(0, 10);
}

function windowsFromTable(t: DateTable, text: string): ScheduleWindow[] {
  const k = t.rows[0].dates.length;
  if (k === 1) {
    const off = claimOffsets(text);
    if (!off) return [];
    return t.rows.map((r) => ({
      from: shiftBack(r.dates[0].day, off.from, off.unit),
      to: shiftBack(r.dates[0].day, off.to, off.unit),
    }));
  }
  const cols = pickWindowColumns(t.rows);
  if (!cols) return [];
  const [i, j] = cols;
  const out: ScheduleWindow[] = [];
  for (const r of t.rows) {
    const span = r.dates[j].day - r.dates[i].day;
    if (span >= 0 && span <= MAX_WINDOW_DAYS) {
      out.push({ from: r.dates[i].iso, to: r.dates[j].iso });
      continue;
    }
    const pay = r.dates.find((_, c) => c !== i && c !== j);
    const fixed = fixYearTypo(r.dates[i], r.dates[j], pay);
    if (fixed) out.push({ from: fixed[0], to: fixed[1] });
  }
  return out;
}

/**
 * 풋옵션 회차별 청구기간. 풋으로 분류된 표를 모두 모아(페이지가 나뉘어 표가 두 번
 * 나오는 경우 포함) 중복을 빼고 날짜순으로 정렬한다.
 */
export function extractPutSchedule(text: string): ScheduleWindow[] {
  // 한 줄짜리 "표"는 본문 문장 속 날짜쌍인 경우가 많아, 머리글이 풋 표라고 말할 때만
  // 쓴다(조기상환이 한 번뿐인 사채: "구분 조기상환 청구기간 조기상환기일 … 1차 FROM TO 기일").
  const tables = findDateTables(text).filter(
    (t) => t.kind === "put" && (t.rows.length >= 2 || t.byHeader),
  );
  // 청구기간이 칸으로 적힌 표가 있으면 그것만 쓴다. 조기상환일만 있는 목록에서
  // 계산한 기간은 영업일 보정이 없어 하루이틀 어긋나므로 그런 표가 없을 때만 쓴다.
  const withWindow = tables.filter((t) => t.rows[0].dates.length >= 2);
  const fromWindows = collect(withWindow, text);
  if (fromWindows.length >= 1) return fromWindows;
  const computed = collect(
    tables.filter((t) => t.rows[0].dates.length === 1 && t.rows.length >= 2),
    text,
  );
  return computed.length >= 2 ? computed : [];
}

function collect(tables: DateTable[], text: string): ScheduleWindow[] {
  const seen = new Set<string>();
  const rows: ScheduleWindow[] = [];
  for (const t of tables) {
    for (const w of windowsFromTable(t, text)) {
      const key = `${w.from}|${w.to}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(w);
    }
  }
  rows.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  return rows;
}
