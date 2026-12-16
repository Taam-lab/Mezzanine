/**
 * 코벤펀드 신탁재산명세부(.xlsx) 파서.
 *
 * 엑셀을 읽는 부분(SheetJS, .xlsx·.xls)과 분리된 순수 함수라서, 브라우저 업로드 화면과
 * 노드 스크립트가 같은 코드를 쓴다. 입력은 시트별 2차원 셀 배열 (날짜 셀은 일련번호).
 *
 * 운용사마다 명세부 양식이 달라서 두 계열을 지원한다. 열 위치가 아니라 헤더 이름으로
 * 열을 찾으므로 열 순서·시작 열이 달라도 읽힌다.
 *
 *  - TWO_LINE "신탁재산 통합 명세부" (마스터·GVA .xlsx, 비엔비·수성 .xls)
 *    한 종목이 두 줄. 헤더도 두 줄이다 — 윗줄 "자산구분/펀드/구분/종목/…/장부평가액",
 *    아랫줄 "운용역명/펀드명/발행기관/종목명/…/취득가/손익/시가평가액" (사이에 빈 줄이
 *    있을 수 있다). 한 파일에 여러 펀드가 있을 수 있어 펀드코드별로 나눈다.
 *    순자산은 "NAV(:)" 줄.
 *
 *  한 파일에 여러 시트가 있으면 시트마다 읽은 뒤, 같은 펀드의 중복 시트(GVA의 CSV판)와
 *  운용펀드 수익증권만 든 클래스 펀드(GVA Class C)는 뺀다.
 *
 *  - FLAT 한 종목이 한 줄인 표 (라이노스 Alliance1, 씨스퀘어 "총괄명세부", 코리아에셋투자증권)
 *    "소계"/"Total" 줄은 건너뛴다. 열 이름이 운용사마다 달라 후보 이름을 둔다.
 *    펀드명이 파일 안에 없어서 파일명에서 추정하고, 펀드코드는 시트명에서 가져온다.
 *    기준일 열이 없으면 파일명의 날짜(20261031)를 쓴다. 순자산 열이 없으면 비워 둔다.
 */

/**
 * 저장용 자산군. 화면은 이것을 채권(MEZZ·BOND)/주식/기타자산 셋으로 묶어 보여준다
 * (VentureFundsClient). 원본 분류를 남겨 두면 표시 방식을 바꿔도 다시 올릴 필요가 없다.
 */
export type VfAssetClass = "STOCK" | "MEZZ" | "BOND" | "CASH" | "DERIV" | "OTHER";

export type VfSourceFormat = "TWO_LINE" | "FLAT";

export interface ParsedHolding {
  assetClass: VfAssetClass;
  assetClassRaw: string;
  category: string | null;
  mezzType: string | null;
  name: string;
  code: string | null;
  quantity: number | null;
  price: number | null;
  /** 취득원가 — 화면의 "보유금액". */
  acquisitionAmount: number | null;
  bookAmount: number | null;
  /** 평가금액. 미지급보수 같은 부채성 항목은 음수로 넣어 합계가 순자산과 맞게 한다. */
  marketValue: number;
  /** YYYY-MM-DD */
  maturityDate: string | null;
}

export interface ParsedStatement {
  format: VfSourceFormat;
  sheetName: string;
  /** YYYY-MM-DD */
  baseDate: string;
  fundCode: string | null;
  /** 파일 안에 펀드명이 있으면 그 값, 없으면 파일명에서 추정한 값. */
  fundName: string | null;
  manager: string | null;
  nav: number | null;
  navPerUnit: number | null;
  /** 출자원금 — 명세부의 설정액·원본액. 없으면 null. */
  setupAmount: number | null;
  /** 출자좌수 — 명세부의 좌수·잔존좌수. 없으면 null. */
  units: number | null;
  holdings: ParsedHolding[];
}

export interface SheetInput {
  sheet: string;
  data: unknown[][];
}

export interface ParseResult {
  statements: ParsedStatement[];
  errors: string[];
}

// ─── 셀 값 헬퍼 ─────────────────────────────────────────────────────────────

function str(v: unknown): string {
  if (v === null || v === undefined) return "";
  return String(v).trim();
}

/** 헤더 비교용: 공백·줄바꿈 제거. "구    분" → "구분", "예탁원종목\r\n" → "예탁원종목". */
function norm(v: unknown): string {
  return str(v).replace(/\s+/g, "");
}

function num(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const s = str(v).replace(/,/g, "");
  if (!s || !/^-?\d+(\.\d+)?$/.test(s)) return null;
  return Number(s);
}

/** 금액은 원 단위 정수로. */
function amount(v: unknown): number | null {
  const n = num(v);
  return n === null ? null : Math.round(n);
}

const pad2 = (n: number) => String(n).padStart(2, "0");

function ymd(y: number, mo: number, d: number): string | null {
  if (y < 1900 || y > 2999 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${y}-${pad2(mo)}-${pad2(d)}`;
}

/** 엑셀 날짜 일련번호(1900 체계)로 볼 범위: 2000-01-01 ~ 2100-12-31. */
const SERIAL_MIN = 36526;
const SERIAL_MAX = 73415;

/**
 * 명세부마다 날짜를 적는 방식이 다르다:
 *  "2026.10.31" / "2026-10-31" 문자열, 20261031 숫자(비엔비 상환일),
 *  엑셀 날짜 셀(시트 리더가 일련번호 46326 으로 넘겨준다).
 * 일련번호를 Date 로 받지 않는 이유: 브라우저(KST)에서 만든 Date 는 자정이 UTC 로
 * 전날 15시가 되어 하루가 밀린다. 숫자로 받아 UTC 로 직접 계산한다.
 */
function toIsoDate(v: unknown): string | null {
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    return ymd(v.getUTCFullYear(), v.getUTCMonth() + 1, v.getUTCDate());
  }
  if (typeof v === "number" && Number.isFinite(v)) {
    if (v >= 19000101 && v <= 29991231 && Number.isInteger(v)) {
      return ymd(Math.floor(v / 10000), Math.floor(v / 100) % 100, v % 100);
    }
    if (v >= SERIAL_MIN && v <= SERIAL_MAX) {
      const d = new Date(Math.round((Math.floor(v) - 25569) * 86400000));
      return ymd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
    }
    return null;
  }
  const s = str(v);
  const m = s.match(/^(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})/) ?? s.match(/^(\d{4})(\d{2})(\d{2})$/);
  return m ? ymd(Number(m[1]), Number(m[2]), Number(m[3])) : null;
}

/** 만기일: 예금의 "2999-12-31" 같은 자리채움 값은 버린다. */
function toMaturity(v: unknown): string | null {
  const d = toIsoDate(v);
  if (!d) return null;
  const y = Number(d.slice(0, 4));
  return y >= 2000 && y < 2200 ? d : null;
}

/** 이름들 중 처음 찾은 열. 운용사마다 같은 열을 다르게 부른다 (평가액/적용평가액 등). */
function findCol(row: unknown[] | undefined, ...names: string[]): number {
  if (!row) return -1;
  for (const name of names) {
    const target = norm(name);
    const i = row.findIndex((v) => norm(v) === target);
    if (i >= 0) return i;
  }
  return -1;
}

function cell(row: unknown[] | undefined, col: number): unknown {
  return row && col >= 0 ? row[col] : undefined;
}

/** "NAV:" 같은 라벨 오른쪽에서 처음 나오는 숫자. */
function numberRightOf(row: unknown[], col: number): number | null {
  for (let i = col + 1; i < row.length; i++) {
    const n = num(row[i]);
    if (n !== null) return n;
  }
  return null;
}

// ─── 자산 분류 ──────────────────────────────────────────────────────────────

function detectBondMezz(name: string): string | null {
  const m =
    name.match(/(CB|EB|BW)(\s*\(.*\))?\s*$/i) ?? name.match(/\d\s*(CB|EB|BW)(?![A-Z])/i);
  if (m) return m[1].toUpperCase();
  if (/전환사채/.test(name)) return "CB";
  if (/교환사채/.test(name)) return "EB";
  if (/신주인수권/.test(name)) return "BW";
  return null;
}

function detectStockMezz(name: string): string | null {
  if (/RCPS|상환전환우선/i.test(name)) return "RCPS";
  if (/\bCPS\b|전환우선/i.test(name)) return "CPS";
  return null;
}

function classify(
  rawClass: string,
  name: string,
): { assetClass: VfAssetClass; mezzType: string | null } {
  const r = rawClass.replace(/\s+/g, "");
  if (/스왑|선물|옵션|파생/.test(r)) return { assetClass: "DERIV", mezzType: null };
  if (/REPO|현금|예금|예치|콜론|유동|단기/i.test(r)) return { assetClass: "CASH", mezzType: null };
  // 명세부가 주식과 따로 분류한 ETF·수익증권 (예: TIGER 단기통안채 — 유동성 관리용)
  if (/^(ETF|수익증권)$/i.test(r)) return { assetClass: "OTHER", mezzType: null };
  // "차입"(수성): 빌려 온 주식. 갚아야 할 부채와 짝이라 펀드의 주식 보유로 보지 않는다.
  if (/차입|대차/.test(r)) return { assetClass: "OTHER", mezzType: null };
  // 전자단기사채는 만기 한두 달짜리라 사실상 현금성.
  if (/전단채/.test(r) || /\(단\)\s*$/.test(name)) return { assetClass: "CASH", mezzType: null };
  if (/채권|사채/.test(r)) {
    const mezz = detectBondMezz(name);
    return mezz ? { assetClass: "MEZZ", mezzType: mezz } : { assetClass: "BOND", mezzType: null };
  }
  if (/주식|ETF|수익증권/i.test(r)) {
    const mezz = detectStockMezz(name);
    return mezz ? { assetClass: "MEZZ", mezzType: mezz } : { assetClass: "STOCK", mezzType: null };
  }
  return { assetClass: "OTHER", mezzType: null };
}

/**
 * 출자원금 라벨. 운용사마다 설정액(아이트러스트)·원본액(하나펀드서비스)·출자금으로
 * 달리 적는다. "설정액계" 처럼 뒤에 글자가 붙는 경우까지 받는다.
 */
const SETUP_LABEL = /^(원본액|설정액|설정원본|출자금|출자원금)[계액]?:?$/;

/** 출자좌수 라벨. */
const UNITS_LABEL = /^(좌수|총좌수|잔존좌수|발행좌수|수익증권좌수)[계]?:?$/;

/** 미지급보수 등 부채성 기타 항목. 명세부에는 양수로 적혀 있다. */
function isLiability(name: string): boolean {
  return /^(미지급|선수|예수)/.test(name.replace(/\s+/g, ""));
}

function makeHolding(args: {
  rawClass: string;
  category: string;
  name: string;
  code: string;
  quantity: number | null;
  price: number | null;
  acquisitionAmount: number | null;
  bookAmount: number | null;
  marketValue: number | null;
  maturity: unknown;
}): ParsedHolding {
  const { assetClass, mezzType } = classify(args.rawClass, args.name);
  let mv = args.marketValue ?? 0;
  if (assetClass === "OTHER" && isLiability(args.name)) mv = -Math.abs(mv);
  const hasMaturity = assetClass === "MEZZ" || assetClass === "BOND";
  return {
    assetClass,
    assetClassRaw: args.rawClass,
    category: args.category || null,
    mezzType,
    name: args.name,
    code: args.code || null,
    quantity: args.quantity,
    price: args.price !== null && args.price > 0 ? args.price : null,
    acquisitionAmount: args.acquisitionAmount,
    bookAmount: args.bookAmount,
    marketValue: mv,
    maturityDate: hasMaturity ? toMaturity(args.maturity) : null,
  };
}

// ─── 파일명 → 펀드명 추정 ──────────────────────────────────────────────────

const FILENAME_NOISE =
  /신탁재산|통합|총괄|명세부|명세서|보유현황|보유종목|종목별|월말|기준|코스닥벤처|코벤|\((운용|판매|수탁)\)/g;

export function fundNameFromFileName(fileName: string): string | null {
  let s = fileName.replace(/\.[^.]+$/, "");
  s = s.replace(/(^|[_\s-])\d{6,8}(?=$|[_\s-])/g, " ");
  s = s.replace(FILENAME_NOISE, " ");
  s = s.replace(/[_]+/g, " ").replace(/\s+/g, " ").trim();
  return s || null;
}

/**
 * 시트명 앞머리가 펀드코드면 쓴다 ("2205", "20007_신탁재산 총괄명세부" → "20007").
 * "Sheet1" 같은 기본 이름은 제외.
 */
function fundCodeFromSheetName(sheet: string): string | null {
  const m = sheet.trim().match(/^([0-9A-Za-z-]{2,20})(?:_|\s|$)/);
  if (!m || /^sheet\d*$/i.test(m[1])) return null;
  return m[1];
}

// ─── TWO_LINE ───────────────────────────────────────────────────────────────

function parseTwoLine(s: SheetInput): ParsedStatement[] | null {
  const data = s.data;
  // 헤더 두 줄 사이에 빈 줄이 끼는 명세부가 있다 (GVA·수성: 7행, 9행).
  let h = -1;
  let h2 = -1;
  for (let r = 0; r < Math.min(data.length - 1, 40) && h < 0; r++) {
    if (findCol(data[r], "자산구분") < 0) continue;
    for (let k = r + 1; k <= r + 3 && k < data.length; k++) {
      if (findCol(data[k], "운용역명") >= 0 && findCol(data[k], "시가평가액") >= 0) {
        h = r;
        h2 = k;
        break;
      }
    }
  }
  if (h < 0) return null;

  const H1 = data[h];
  const H2 = data[h2];
  const c = {
    cls: findCol(H1, "자산구분"),
    fundCode: findCol(H1, "펀드"),
    category: findCol(H1, "구분"),
    code: findCol(H1, "종목"),
    qty: findCol(H1, "주수/계약수/액면"),
    price: findCol(H1, "행사가격/종가"),
    book: findCol(H1, "장부평가액"),
    fundName: findCol(H2, "펀드명"),
    name: findCol(H2, "종목명"),
    acq: findCol(H2, "취득가"),
    mv: findCol(H2, "시가평가액"),
    maturity: findCol(H2, "상환일"),
    unitPrice: findCol(H2, "적용단가"),
  };
  const missing = Object.entries({
    자산구분: c.cls,
    펀드: c.fundCode,
    종목명: c.name,
    시가평가액: c.mv,
  })
    .filter(([, i]) => i < 0)
    .map(([k]) => k);
  if (missing.length) {
    throw new Error(`[${s.sheet}] 필수 열을 찾지 못했습니다: ${missing.join(", ")}`);
  }

  // 머리말: 운용사명, 기준일 (문자열 "2026.10.31" 이거나 엑셀 날짜 셀)
  let baseDate: string | null = null;
  let manager: string | null = null;
  for (let r = 0; r < h; r++) {
    for (const v of data[r] ?? []) {
      const t = str(v);
      if (!t) continue;
      if (!baseDate) baseDate = toIsoDate(v);
      if (!manager && /운용|자산|투자/.test(t) && !/명세|신탁재산|[:：]/.test(t)) manager = t;
    }
  }

  const funds = new Map<string, { fundName: string | null; holdings: ParsedHolding[] }>();
  const navs = new Map<
    string,
    { nav: number | null; navPerUnit: number | null; setupAmount: number | null; units: number | null }
  >();
  let lastNavFund: string | null = null;

  for (let r = h2 + 1; r < data.length; r++) {
    const row = data[r];
    if (!row) continue;

    // 펀드 합계: "000006 | NAV: | 2,598,350,279 ..." 다음 줄 "기준가: | 1039.37"
    // (비엔비는 콜론 없이 "NAV" / "기준가"). 펀드코드는 라벨 왼쪽의 첫 값.
    const navCol = row.findIndex((v) => /^NAV:?$/i.test(norm(v)));
    if (navCol >= 0) {
      const code = row.slice(0, navCol).map(str).find(Boolean) ?? "";
      navs.set(code, {
        nav: numberRightOf(row, navCol),
        navPerUnit: null,
        setupAmount: null,
        units: null,
      });
      lastNavFund = code;
      continue;
    }
    const bpCol = row.findIndex((v) => /^기준가:?$/.test(norm(v)));
    if (bpCol >= 0) {
      const entry = lastNavFund ? navs.get(lastNavFund) : undefined;
      if (entry) entry.navPerUnit = numberRightOf(row, bpCol);
      continue;
    }
    // 출자원금·출자좌수. 운용사마다 설정액/원본액/좌수/잔존좌수로 달리 적는다.
    const setupCol = row.findIndex((v) => SETUP_LABEL.test(norm(v)));
    if (setupCol >= 0) {
      const entry = lastNavFund ? navs.get(lastNavFund) : undefined;
      if (entry && entry.setupAmount === null) entry.setupAmount = numberRightOf(row, setupCol);
      continue;
    }
    const unitsCol = row.findIndex((v) => UNITS_LABEL.test(norm(v)));
    if (unitsCol >= 0) {
      const entry = lastNavFund ? navs.get(lastNavFund) : undefined;
      if (entry && entry.units === null) entry.units = numberRightOf(row, unitsCol);
      continue;
    }

    // 종목 첫 줄: 자산구분 칸에 글자, 펀드 칸에 펀드코드(공백·한글 없음).
    // 소계 줄은 자산구분 칸에 펀드코드가 들어 있고, 둘째 줄은 펀드 칸에 펀드명이 있어 걸러진다.
    const rawClass = str(row[c.cls]);
    const fundCode = str(row[c.fundCode]);
    if (!rawClass || /^\d+$/.test(rawClass)) continue;
    if (!/^[0-9A-Za-z_-]+$/.test(fundCode)) continue;
    const line2 = data[r + 1];
    const name = str(cell(line2, c.name));
    if (!name) continue;
    r++; // 둘째 줄까지 소비

    const price = num(cell(row, c.price));
    const unitPrice = num(cell(line2, c.unitPrice));
    const bookAmount = amount(cell(row, c.book));
    const fund = funds.get(fundCode) ?? {
      fundName: str(cell(line2, c.fundName)) || null,
      holdings: [],
    };
    fund.holdings.push(
      makeHolding({
        rawClass,
        category: str(cell(row, c.category)),
        name,
        code: str(cell(row, c.code)),
        quantity: num(cell(row, c.qty)),
        price: price && price > 0 ? price : unitPrice,
        acquisitionAmount: amount(cell(line2, c.acq)),
        bookAmount,
        // 선물·스왑의 "시가평가액" 칸에는 계약금액(명목)이 들어 있다 (비엔비: 알테오젠
        // 개별선물 매도 9.8억). 실제 가치는 일일정산 후의 장부평가액(보통 0)이다.
        marketValue: /선물|스왑|옵션/.test(rawClass) ? bookAmount : amount(cell(line2, c.mv)),
        maturity: cell(line2, c.maturity),
      }),
    );
    funds.set(fundCode, fund);
  }

  if (funds.size === 0) return [];
  if (!baseDate) throw new Error(`[${s.sheet}] 기준일을 찾지 못했습니다.`);

  return Array.from(funds.entries()).map(([fundCode, f]) => ({
    format: "TWO_LINE" as const,
    sheetName: s.sheet,
    baseDate: baseDate!,
    fundCode,
    fundName: f.fundName,
    manager,
    nav: navs.get(fundCode)?.nav ?? null,
    navPerUnit: navs.get(fundCode)?.navPerUnit ?? null,
    setupAmount: navs.get(fundCode)?.setupAmount ?? null,
    units: navs.get(fundCode)?.units ?? null,
    holdings: f.holdings,
  }));
}

// ─── FLAT ───────────────────────────────────────────────────────────────────

const SUBTOTAL_NAME = /^(소계|합계|전체합계|총계|자산합계|total)$/i;

/**
 * FLAT 양식의 열 이름. 운용사마다 이름이 달라 후보를 순서대로 찾는다.
 *  - 라이노스(Alliance1): 일자/수량/장부가액/평가액/취득액/종가/만기일/순자산
 *  - 씨스퀘어: 액면수량/장부평가액/적용평가액/취득금액/적용단가/상환일 (일자·순자산 없음)
 *  - GVA CSV 시트: 처리일자/주수/계약수/액면/취득가/행사가격/종가/시가평가액/상환일자
 *  - 코리아에셋투자증권: 기준일/액면/주수/취득금액(기준)/평가금액(기준)/당일종가/만기일
 * 평가금액은 "적용평가액"을 "시가평가액"보다 먼저 본다 — 예금은 시가평가액이 0 이고
 * 적용평가액에 잔액이 있다.
 */
const FLAT_MV_COLS = ["평가액", "적용평가액", "평가금액", "평가금액(기준)", "시가평가액"];

/** 머리말에 적힌 운용사(위탁사) 이름. 예: "코리아에셋투자증권". */
function managerFromHeader(data: unknown[][], headerRow: number): string | null {
  for (let r = 0; r < headerRow; r++) {
    for (const v of data[r] ?? []) {
      const t = str(v);
      if (/(자산운용|투자증권|운용)$/.test(t) && !/[:：]/.test(t)) return t;
    }
  }
  return null;
}

/** 파일명 속 날짜: "20261031", "2026.10.31", "_261031_" (YYMMDD). */
function dateFromFileName(fileName: string): string | null {
  const base = fileName.replace(/\.[^.]+$/, "");
  const m8 = base.match(/(20\d{2})(\d{2})(\d{2})/);
  if (m8) return toIsoDate(`${m8[1]}-${m8[2]}-${m8[3]}`);
  const sep = base.match(/(20\d{2})[.\-](\d{1,2})[.\-](\d{1,2})/);
  if (sep) return toIsoDate(`${sep[1]}-${sep[2]}-${sep[3]}`);
  const m6 = base.match(/(?:^|[_\s-])(\d{2})(\d{2})(\d{2})(?=$|[_\s-])/);
  return m6 ? toIsoDate(`20${m6[1]}-${m6[2]}-${m6[3]}`) : null;
}

function parseFlat(s: SheetInput, fileName: string): ParsedStatement | null {
  const data = s.data;
  let h = -1;
  for (let r = 0; r < Math.min(data.length, 30); r++) {
    if (
      findCol(data[r], "자산구분") >= 0 &&
      findCol(data[r], "종목명") >= 0 &&
      findCol(data[r], ...FLAT_MV_COLS) >= 0
    ) {
      h = r;
      break;
    }
  }
  if (h < 0) return null;

  const H = data[h];
  const c = {
    date: findCol(H, "일자", "기준일", "기준일자", "처리일자"),
    cls: findCol(H, "자산구분"),
    name: findCol(H, "종목명"),
    code: findCol(H, "종목코드", "표준코드"),
    qty: findCol(H, "수량", "액면수량", "보유수량", "주수/계약수/액면", "액면/주수"),
    book: findCol(H, "장부가액", "장부평가액", "장부금액"),
    mv: findCol(H, ...FLAT_MV_COLS),
    acq: findCol(H, "취득액", "취득금액", "취득가", "취득금액(기준)"),
    price: findCol(H, "종가", "적용단가", "평가단가", "행사가격/종가", "당일종가"),
    maturity: findCol(H, "만기일", "상환일", "상환일자"),
    category: findCol(H, "자산분류", "자산분류체계(L5)", "유가증권종류", "구분"),
    nav: findCol(H, "순자산", "순자산총액"),
    navPerUnit: findCol(H, "기준가격", "기준가"),
    setupAmount: findCol(H, "원본액", "설정액", "설정원본", "출자금", "출자원금"),
    units: findCol(H, "좌수", "총좌수", "잔존좌수", "발행좌수", "수익증권좌수"),
    fundName: findCol(H, "펀드명"),
    fundCode: findCol(H, "펀드코드"),
    position: findCol(H, "포지션"),
  };

  let baseDate: string | null = null;
  let nav: number | null = null;
  let navPerUnit: number | null = null;
  let fundName: string | null = null;
  let fundCode: string | null = null;
  let setupAmount: number | null = null;
  let units: number | null = null;
  const holdings: ParsedHolding[] = [];

  for (let r = h + 1; r < data.length; r++) {
    const row = data[r];
    if (!row) continue;
    const name = str(row[c.name]);
    const rawClass = str(row[c.cls]);
    if (!baseDate) baseDate = toIsoDate(cell(row, c.date));
    if (nav === null) {
      const n = amount(cell(row, c.nav));
      if (n) nav = n;
    }
    if (navPerUnit === null) {
      const n = num(cell(row, c.navPerUnit));
      if (n) navPerUnit = n;
    }
    if (setupAmount === null) {
      const n = amount(cell(row, c.setupAmount));
      if (n) setupAmount = n;
    }
    if (units === null) {
      const n = num(cell(row, c.units));
      if (n) units = n;
    }
    if (!fundName) fundName = str(cell(row, c.fundName)) || null;
    if (!fundCode) fundCode = str(cell(row, c.fundCode)) || null;

    if (!name || !rawClass || SUBTOTAL_NAME.test(name.replace(/\s+/g, ""))) continue;
    // 팔았지만 결제 전인 주식(코리아에셋 "매도미결제")은 같은 금액이 "주식미수입금"으로도
    // 잡혀 있다. 이미 판 주식이라 미수금 쪽만 남긴다.
    if (/매도미결제/.test(str(cell(row, c.position)))) continue;

    holdings.push(
      makeHolding({
        rawClass,
        category: str(cell(row, c.category)),
        name,
        code: str(cell(row, c.code)),
        quantity: num(cell(row, c.qty)),
        price: num(cell(row, c.price)),
        acquisitionAmount: amount(cell(row, c.acq)),
        bookAmount: amount(cell(row, c.book)),
        marketValue: amount(cell(row, c.mv)),
        maturity: cell(row, c.maturity),
      }),
    );
  }

  if (holdings.length === 0) return null;
  if (!baseDate) baseDate = dateFromFileName(fileName);
  if (!baseDate) throw new Error(`[${s.sheet}] 기준일(일자)을 찾지 못했습니다.`);

  return {
    format: "FLAT",
    sheetName: s.sheet,
    baseDate,
    fundCode: fundCode ?? fundCodeFromSheetName(s.sheet),
    fundName: fundName ?? fundNameFromFileName(fileName),
    manager: managerFromHeader(data, h),
    nav,
    navPerUnit,
    holdings,
    setupAmount,
    units,
  };
}

// ─── 진입점 ─────────────────────────────────────────────────────────────────

const addNullable = (a: number | null, b: number | null) =>
  a === null && b === null ? null : (a ?? 0) + (b ?? 0);

/**
 * 같은 종목의 매입 회차별 줄(예: 알테오젠 1,157주 + 419주)을 한 줄로 합친다.
 * 종목코드가 다르면(스왑 계약 두 건 등) 따로 둔다.
 */
function mergeLots(holdings: ParsedHolding[]): ParsedHolding[] {
  const byKey = new Map<string, ParsedHolding>();
  for (const h of holdings) {
    const key = `${h.assetClass}|${h.code ?? h.name}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, { ...h });
      continue;
    }
    prev.quantity = addNullable(prev.quantity, h.quantity);
    prev.acquisitionAmount = addNullable(prev.acquisitionAmount, h.acquisitionAmount);
    prev.bookAmount = addNullable(prev.bookAmount, h.bookAmount);
    prev.marketValue += h.marketValue;
    prev.price = prev.price ?? h.price;
    prev.maturityDate = prev.maturityDate ?? h.maturityDate;
  }
  return Array.from(byKey.values());
}

export function parseVentureFundStatement(fileName: string, sheets: SheetInput[]): ParseResult {
  const statements: ParsedStatement[] = [];
  const errors: string[] = [];

  for (const s of sheets) {
    try {
      const twoLine = parseTwoLine(s);
      if (twoLine) {
        statements.push(...twoLine);
        continue;
      }
      const flat = parseFlat(s, fileName);
      if (flat) statements.push(flat);
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
    }
  }
  for (const st of statements) st.holdings = mergeLots(st.holdings);

  // 한 파일에 같은 펀드가 여러 시트로 들어 있으면(GVA: 명세부 + 같은 내용의 CSV 시트)
  // 펀드코드·기준일이 같은 것은 처음 읽은 것만 둔다.
  const seen = new Set<string>();
  const unique = statements.filter((st) => {
    const key = `${st.fundCode ?? st.fundName}|${st.baseDate}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  // 클래스 펀드(GVA "Class C")는 같은 파일의 운용펀드 수익증권 한 줄만 들고 있다.
  // 보유종목이 모두 그 파일의 다른 펀드코드면 빼고 운용펀드만 남긴다.
  const codes = new Set(unique.map((st) => st.fundCode).filter(Boolean));
  const result = unique.filter(
    (st) =>
      !st.holdings.every((h) => h.code && h.code !== st.fundCode && codes.has(h.code)),
  );

  if (result.length === 0 && errors.length === 0) {
    errors.push("명세부 양식을 알아보지 못했습니다. 보유종목 표의 헤더(자산구분·종목명·평가액)를 찾을 수 없습니다.");
  }
  return { statements: result, errors };
}

/** 보유종목 평가금액 합계 (부채성 항목 포함). */
export function sumMarketValue(holdings: Pick<ParsedHolding, "marketValue">[]): number {
  return holdings.reduce((a, h) => a + h.marketValue, 0);
}
