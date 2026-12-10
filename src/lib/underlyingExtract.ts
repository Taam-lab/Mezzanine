/**
 * 신탁재산명세부 종목명에서 기초자산(발행회사)을 뽑아낸다.
 *
 * 명세부의 종목명은 운용사마다 제각각이다.
 *   "팬스타엔터프라이즈3CB"        → 팬스타엔터프라이즈
 *   "에브리봇 4회차 전환사채"       → 에브리봇
 *   "(주)무학 7CB"                → 무학
 *   "SK케미칼5EB(전)"             → SK케미칼
 *   "알테오젠"                     → 알테오젠 (주식은 종목명이 곧 기초자산)
 *   "제3회 무보증 사모 전환사채"     → null (회사명이 아예 없다)
 *
 * 종목코드를 붙이는 일(네이버 종목검색)은 underlyingResolve.ts 가 하고, 여기서는
 * 문자열만 다룬다 — 네트워크 없이 테스트할 수 있게.
 */

/** 메자닌 표기: 회차 + 종류. "3CB", "제4회차 전환사채", "5 EB" 등. */
const MEZZ_TAIL =
  /\s*(?:제\s*)?\d*\s*(?:회차?)?\s*(?:CB|BW|EB|RCPS|CPS|전환사채|교환사채|신주인수권부?사채|상환전환우선주|전환우선주)\s*$/i;

/** 사채 수식어 — 회사명 뒤에 붙어 오는 경우가 있다. */
const BOND_WORDS =
  /\s*(?:무기명식|이권부|무보증|보증|사모|공모|분리형|비분리형|신주인수권증권|신주인수권)\s*/g;

/** 꼬리 괄호: "(전)", "(사모)", "(13)", "(주)" 등. */
const TAIL_PAREN = /\s*[(（][^)）]{0,12}[)）]\s*$/;

/** 우선주 표기: "삼성전자우", "현대차2우B", "(우)". */
const PREFERRED_TAIL = /\s*(?:\d+)?우(?:B|신)?\s*$/;

const COMPANY_PREFIX = /^\s*(?:\(주\)|㈜|주식회사)\s*/;
const COMPANY_SUFFIX = /\s*(?:\(주\)|㈜|주식회사)\s*$/;

/**
 * 비교용 정규화 — 띄어쓰기·(주)·마침표를 없애고 소문자로.
 * "SK 케미칼" 과 "에스케이케미칼" 은 다른 문자열이라 여기서 합쳐지지 않는다 (의도).
 */
export function normalizeCompanyName(name: string): string {
  return name
    .replace(COMPANY_PREFIX, "")
    .replace(COMPANY_SUFFIX, "")
    .replace(/[\s.·,'"]/g, "")
    .toLowerCase();
}

/**
 * 종목명 → 기초자산 회사명. 뽑아낼 수 없으면 null.
 *
 * @param assetClass 명세부 분류. MEZZ·BOND 는 회차·종류를 떼고, STOCK 은 우선주 표기만 뗀다.
 */
export function extractUnderlyingName(
  rawName: string,
  assetClass: string,
): string | null {
  if (!rawName) return null;
  let s = rawName.replace(/\s+/g, " ").trim();

  // 현금성·파생·기타는 기초자산이라는 게 없다.
  if (assetClass === "CASH" || assetClass === "DERIV" || assetClass === "OTHER") return null;

  s = s.replace(COMPANY_PREFIX, "").replace(COMPANY_SUFFIX, "");

  if (assetClass === "STOCK") {
    s = s.replace(TAIL_PAREN, "").trim();
    s = s.replace(PREFERRED_TAIL, "").trim();
    return cleanOrNull(s);
  }

  // 메자닌·일반 채권: 꼬리에 붙은 회차·종류·수식어를 떼어낸다.
  // 괄호와 메자닌 표기가 번갈아 붙는 경우가 있어("…5EB(전)") 더 줄지 않을 때까지 반복.
  for (let i = 0; i < 4; i++) {
    const before = s;
    s = s.replace(TAIL_PAREN, "").trim();
    s = s.replace(MEZZ_TAIL, "").trim();
    if (s === before) break;
  }
  s = s.replace(BOND_WORDS, " ").replace(/\s+/g, " ").trim();
  // 수식어를 떼고 나서 회차·종류가 드러나는 경우 ("무학 제7회 무보증 CB")
  for (let i = 0; i < 2; i++) {
    const before = s;
    s = s.replace(MEZZ_TAIL, "").trim();
    if (s === before) break;
  }
  // 떼고 남은 회차 숫자 ("팬스타엔터프라이즈3" → "팬스타엔터프라이즈")
  if (s !== rawName.trim()) s = s.replace(/\s*(?:제\s*)?\d{1,3}\s*(?:회차?)?\s*$/, "").trim();
  s = s.replace(COMPANY_SUFFIX, "").trim();

  return cleanOrNull(s);
}

/**
 * 회사명으로 쓸 수 있는 꼴인지. 남은 게 숫자·기호뿐이거나 한 글자면 포기한다
 * ("제3회 무보증 사모 전환사채" 처럼 회사명이 아예 없는 줄).
 */
function cleanOrNull(s: string): string | null {
  const t = s.trim();
  if (t.length < 2) return null;
  if (!/[가-힣A-Za-z]/.test(t)) return null;
  // 회사명이 아니라 사채 설명만 남은 경우
  if (/^(?:제\s*\d+|회차|사채|전환|교환|신주인수권)/.test(t)) return null;
  return t;
}
