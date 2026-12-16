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

/**
 * 주식 칸에 들어오는 권리·신주 표기.
 * 명세부는 메자닌에서 나온 주식을 "에이팩트1신주인수(보)", "우리기술12전환(보)" 처럼
 * 회차와 권리 종류를 붙여 적는다. 기초자산은 그 앞의 회사다.
 */
const RIGHTS_TAIL =
  /\s*(?:제\s*)?\d*\s*(?:회차?)?\s*(?:상환전환우선주|전환우선주|우선주|신주인수권?|신주인수|전환신주|전환|공모신주|신주|인수권)\s*$/;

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
    // "(보)", "(우)" 같은 꼬리 괄호 → 권리 표기 → 우선주 표기 순으로 벗긴다.
    for (let i = 0; i < 3; i++) {
      const before = s;
      s = s.replace(TAIL_PAREN, "").trim();
      s = s.replace(RIGHTS_TAIL, "").trim();
      if (s === before) break;
    }
    s = s.replace(PREFERRED_TAIL, "").trim();
    // 권리 표기를 떼고 남은 회차 숫자
    if (s !== rawName.trim()) s = s.replace(/\s*(?:제\s*)?\d{1,3}\s*(?:회차?)?\s*$/, "").trim();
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

/**
 * 한국 표준코드(ISIN)에서 발행사의 종목코드를 뽑는다.
 *
 *   주권   KR? + 종목코드6 + 검증3      KR7477850002 → 477850 (마키나락스)
 *                                      KR70053F0003 → 0053F0 (티앤이코리아)
 *   회사채 KR6 + 발행사5 + 1 + ...      KR6054542FB3 → 054540 (삼영엠텍)
 *                                      KR6255221FC9 → 255220 (SG, 옛 에스지이)
 *
 * 이름으로 찾는 것보다 훨씬 정확하다 — 상호가 바뀐 회사(에스지이→SG)도 잡히고,
 * 명세부마다 다른 표기에도 흔들리지 않는다. 실제 명세부 13건으로 확인했다.
 *
 * 다만 **교환사채(EB)는 발행사일 뿐 교환대상이 아니다.** 교환대상이 다른 회사인
 * 경우가 있어(다솔1EB → 에르코스 보통주) EB 는 따로 확인해야 한다.
 *
 * 비상장사가 발행한 채권이면 여기서 나온 코드가 실재하지 않으므로,
 * 쓰기 전에 그 코드가 상장 종목인지 반드시 확인한다 (underlyingResolve).
 */
export function isinToStockCode(isin: string | null | undefined): string | null {
  if (!isin) return null;
  const s = isin.trim().toUpperCase();
  // 회사채: 발행사 코드 5자리 + 회차. 보통주 코드는 끝이 0 이다.
  if (/^KR6[0-9A-Z]{6}/.test(s) && s.length >= 12) return s.slice(3, 8) + "0";
  // 주권·신주인수권·전환신주 등: 4~9번째 여섯 글자가 곧 종목코드.
  //   KR7477850002 → 477850   KR70053F0003 → 0053F0 (티앤이코리아)
  //   KRX200470013 → 200470   KRB0231Y0003 → 0231Y0 (신영스팩12호)
  if (/^KR[0-9A-Z]{10}$/.test(s)) return s.slice(3, 9);
  return null;
}
