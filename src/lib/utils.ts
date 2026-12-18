import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatKRW(amount: number | bigint | null | undefined): string {
  if (amount === null || amount === undefined) return "-";
  const num = typeof amount === "bigint" ? Number(amount) : amount;
  return new Intl.NumberFormat("ko-KR").format(num) + "원";
}

/** "2억원", "2.5억원", "3,000만원". 억·조는 소수 둘째 자리까지 (2.5억이 "3억"으로 반올림되지 않게). */
export function formatKRWShort(amount: number | bigint | null | undefined): string {
  if (amount === null || amount === undefined) return "-";
  const num = typeof amount === "bigint" ? Number(amount) : amount;
  const dec2 = (n: number) => n.toLocaleString("ko-KR", { maximumFractionDigits: 2 });
  if (Math.abs(num) >= 1_000_000_000_000) return dec2(num / 1_000_000_000_000) + "조원";
  if (Math.abs(num) >= 100_000_000) return dec2(num / 100_000_000) + "억원";
  if (Math.abs(num) >= 10_000) return Math.round(num / 10_000).toLocaleString("ko-KR") + "만원";
  return formatKRW(num);
}

export function formatPercent(value: number | null | undefined, decimals = 2): string {
  if (value === null || value === undefined) return "-";
  return value.toFixed(decimals) + "%";
}

/**
 * 날짜·시간 표시는 실행 환경의 타임존이 아니라 항상 한국 시간(KST) 기준.
 *
 * 이 함수들은 서버 렌더(Vercel = UTC)와 브라우저(KST) 양쪽에서 돈다. 로컬 타임존을
 * 따르면 같은 값이 서버에선 "오전 1:00", 브라우저에선 "오전 10:00" 으로 찍혀
 * 하이드레이션 불일치가 난다 — React 18 은 그 경우 서버 HTML 을 버리고 그 구간을
 * 클라이언트에서 처음부터 다시 렌더한다 (콘솔 에러 + 렌더 두 번). 사용자는 KST
 * 브라우저라 화면에 보이는 값은 예전과 같다.
 */
const KST = "Asia/Seoul";
const KST_OFFSET_MS = 9 * 3600_000;

export function formatDate(date: Date | string | null | undefined): string {
  if (!date) return "-";
  const d = typeof date === "string" ? new Date(date) : date;
  return d.toLocaleDateString("ko-KR", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: KST,
  });
}

export function formatDateTime(date: Date | string | null | undefined): string {
  if (!date) return "-";
  const d = typeof date === "string" ? new Date(date) : date;
  return d.toLocaleString("ko-KR", { timeZone: KST });
}

/** "2026. 11. 6." — 오늘(KST) 날짜 표기 */
export function formatTodayKST(): string {
  return new Date().toLocaleDateString("ko-KR", { timeZone: KST });
}

/**
 * 차트 x축용 "MM/DD". date-fns 의 format(d, "MM/dd") 를 대체하려고 만든 것으로,
 * 저장소 전체에서 그 호출 한 곳 때문에 의존성을 들고 있을 이유가 없었다.
 *
 * 반드시 KST 기준이어야 한다 — getUTC* 나 toISOString().slice() 를 그대로 쓰면
 * 09시 이전 KST 스냅샷의 x축이 하루씩 밀린다. (+9h 한 뒤 getUTC* 로 읽는 건 KST 벽시계)
 * toLocaleDateString("ko-KR") 도 안 된다 ("09. 22." 형태라 표기가 달라짐).
 */
export function formatMonthDay(date: Date | string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  const kst = new Date(d.getTime() + KST_OFFSET_MS);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(kst.getUTCMonth() + 1)}/${pad(kst.getUTCDate())}`;
}

/**
 * 오늘 KST 자정 (= KST 브라우저에서 `new Date().setHours(0,0,0,0)` 한 값).
 * 서버(UTC)에서도 같은 값이 나와야 풋옵션 "행사 가능/예정/종료" 판정이 서버 렌더와
 * 하이드레이션에서 갈리지 않는다.
 */
export function startOfTodayKST(now: Date = new Date()): Date {
  const kst = new Date(now.getTime() + KST_OFFSET_MS);
  return new Date(
    Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate()) - KST_OFFSET_MS,
  );
}

export const MEZZANINE_TYPES = ["CB", "BW", "EB", "RCPS", "COMMON"] as const;
export const MARKETS = ["KOSPI", "KOSDAQ"] as const;
export const INVESTMENT_TYPES = ["DIRECT", "INDIRECT"] as const;
export const SEVERITY_LEVELS = ["CRITICAL", "WARNING", "INFO"] as const;
export const ALERT_TYPES = [
  "RISK",
  "NEWS",
  "DISCLOSURE",
  "CONVERSION_PRICE_ADJUSTMENT",
] as const;

/**
 * 주가 급등락 알림 타입. 더 만들지 않고(대시보드·워커·POST /api/alerts 모두),
 * 예전에 쌓인 것도 알림함·뱃지·대시보드에서 보이지 않게 거른다.
 * 주가 변동은 대시보드의 "주가 변동 TOP 5" 가 보여 준다. PRICE_MOVEMENT 는 워커의 옛 이름.
 */
export const PRICE_ALERT_TYPES = ["PRICE_MOVE", "PRICE_MOVEMENT"];

export const SEVERITY_LABEL: Record<string, string> = {
  CRITICAL: "긴급",
  WARNING: "중요",
  INFO: "일반",
};

export const SEVERITY_COLOR: Record<string, string> = {
  CRITICAL: "text-red-600 bg-red-50",
  WARNING: "text-yellow-600 bg-yellow-50",
  INFO: "text-green-600 bg-green-50",
};

export const MEZZANINE_TYPE_LABEL: Record<string, string> = {
  CB: "전환사채 (CB)",
  BW: "신주인수권부사채 (BW)",
  EB: "교환사채 (EB)",
  RCPS: "상환전환우선주 (RCPS)",
  COMMON: "보통주",
};

export const INVESTMENT_TYPE_LABEL: Record<string, string> = {
  DIRECT: "직접투자",
  INDIRECT: "간접투자",
};

/** 리스크 체크리스트 = 관리종목 지정 요건 (판정은 src/lib/delistingRules.ts) */
export const RISK_CHECK_LABELS: Record<string, { name: string; category: string }> = {
  R1: { name: "자본잠식·자기자본", category: "재무" },
  R2: { name: "매출액 미달", category: "재무" },
  R3: { name: "법인세비용차감전계속사업손실", category: "재무" },
  R4: { name: "영업손실 지속 (참고)", category: "재무" },
  R5: { name: "감사의견", category: "재무" },
  M1: { name: "시가총액 미달", category: "시장" },
  M2: { name: "주가 1,000원 미달", category: "시장" },
  M3: { name: "거래량 미달", category: "시장" },
  G1: { name: "불성실공시 벌점", category: "거버넌스" },
  G2: { name: "횡령·배임", category: "거버넌스" },
  G3: { name: "회생절차·파산", category: "거버넌스" },
  G4: { name: "관리종목 지정·우려", category: "거버넌스" },
  G5: { name: "매매정지·실질심사", category: "거버넌스" },
  G6: { name: "정기보고서 제출", category: "거버넌스" },
};

/**
 * 금액 입력 해석: "200,000,000", "2억", "2.5억", "3천만", "5000만", "1억2천만" → 원.
 * 해석할 수 없으면 null.
 */
export function parseKrwInput(input: string): number | null {
  const s = input.replace(/[,\s원]/g, "");
  if (!s) return null;
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s));
  const m = s.match(/^(?:(\d+(?:\.\d+)?)억)?(?:(\d+(?:\.\d+)?)(천)?만)?$/);
  if (!m || (!m[1] && !m[2])) return null;
  const eok = m[1] ? Number(m[1]) * 1e8 : 0;
  const man = m[2] ? Number(m[2]) * (m[3] ? 1e7 : 1e4) : 0;
  return Math.round(eok + man);
}

/** 부분 Exit 방식 (선택 입력). */
export const EXIT_METHODS = [
  "전환 후 매도",
  "조기상환(풋)",
  "장외 매각",
  "콜(매도청구권)",
  "만기상환",
  "기타",
] as const;

/**
 * 국내 종목코드인지.
 *
 * 숫자 6자리만 쓰던 시절이 지났다. 거래소가 번호를 다 써서 영문이 섞인 6자리
 * 코드를 쓰기 시작했다 — 티앤이코리아 0053F0, 엘리스 0158S0, 신영스팩12호 0231Y0.
 * 숫자만 받으면 이런 종목이 뉴스·공시·목록에서 통째로 빠진다.
 *
 * 시세 쪽에는 쓰지 않는다. 네이버 시세 보조 엔드포인트가 아직 신형 코드를
 * 모른다("Not Exist Master [0053F0]").
 */
export function isStockCode(v: string | null | undefined): boolean {
  return !!v && /^[0-9][0-9A-Z]{5}$/.test(v);
}
