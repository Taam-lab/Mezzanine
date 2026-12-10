/**
 * 코벤펀드 투자 손익 계산.
 *
 * `/venture-funds` 의 기존 기능(신탁재산명세부 = 펀드가 담고 있는 자산)과는 다른 축이다.
 * 이쪽은 "그 펀드에 넣은 내 돈이 지금 얼마가 됐나" 를 본다.
 *
 * 입력은 거래 내역(납입·매도·분배금)과 단가 두 개(연초 장부단가, 현재 단가)뿐이고
 * 나머지 열은 전부 여기서 계산한다. DB 나 React 에 의존하지 않는 순수 함수라
 * 노드 스크립트로 실제 수치를 검증할 수 있다.
 *
 * ── 좌수와 기준가 ─────────────────────────────────────────────
 * 한국 사모펀드는 기준가를 1,000좌 단위로 쓰는 곳(기준가 1000 에서 시작)과
 * 1좌 단위로 쓰는 곳(기준가 1 에서 시작)이 섞여 있다. 실제 명세에도 둘 다 나온다.
 * 그래서 금액 환산은 `좌수 × 기준가 / unitBase` 로 하고, unitBase 는 최초 납입 행에서
 * 역산한다 (inferUnitBase).
 *
 * ── 원금 소진 방식 ────────────────────────────────────────────
 * 매도 시 줄어드는 원금은 "매도좌수 × 평균취득단가" 로 본다
 * (평균취득단가 = 총납입금액 / 총납입좌수). 선입선출이 아니라 평균법이다.
 * 운용사 명세의 "수익 합계" 와 이 방식이 일치하는 것을 실제 데이터로 확인했다.
 */

export type VfTxnType = "CONTRIBUTION" | "REDEMPTION" | "DISTRIBUTION";

export interface VfTxn {
  /** YYYY-MM-DD */
  txnDate: string;
  type: VfTxnType;
  /** 원 단위, 항상 양수. 납입이면 납입금액, 매도·분배금이면 회수금액. */
  amount: number;
  /** 증감좌수. 납입은 양수, 매도는 음수. 분배금은 좌수 변동이 없어 null. */
  units: number | null;
  /** 그 거래의 기준가. */
  navPerUnit: number | null;
  note: string | null;
}

export interface VfInvestmentInput {
  /** 기준가가 몇 좌 기준인지. 1000 또는 1. */
  unitBase: number;
  /** 연초 장부단가 (직접 입력). 없으면 장부금액 기준을 원금으로 잡는다. */
  openingNavPerUnit: number | null;
  /** 현재 단가 (데일리 입력). 없으면 현재포지션·평가손익을 낼 수 없다. */
  currentNavPerUnit: number | null;
  txns: VfTxn[];
}

export interface VfMetrics {
  /** 투자일자 — 최초 납입일 YYYY-MM-DD. 납입 기록이 없으면 null. */
  firstContributionDate: string | null;
  /** 마지막 거래일 YYYY-MM-DD. */
  lastTxnDate: string | null;
  /** 투자원금 — 납입금액 합계. */
  principal: number;
  contributedUnits: number;
  redeemedUnits: number;
  /** 현재 보유 좌수. */
  remainingUnits: number;
  /** 평균취득단가 (1좌당 원). */
  avgCostPerUnit: number | null;
  /** 현재 잔여 투자금액 — 아직 회수되지 않은 원금. */
  remainingPrincipal: number;
  /** 장부금액 — 잔존좌수 × 연초 장부단가. 연초 단가가 없으면 잔여원금으로 본다. */
  bookAmount: number;
  /** 연초 단가가 없어 원금을 장부금액으로 쓴 경우 true (화면에서 표시를 달리하려고). */
  bookAmountFromPrincipal: boolean;
  /** 현재포지션 — 잔존좌수 × 현재 단가. 현재 단가 미입력이면 null. */
  currentPosition: number | null;
  /** 평가손익 — 현재포지션 − 장부금액. */
  valuationPnl: number | null;
  /** 연초(1/1) 보유 좌수 — 올해 거래 전 좌수. */
  openingUnits: number;
  /** 연초 장부금액 — 연초 보유좌수 × 연초 장부단가. */
  openingBookAmount: number;
  /** 올해 납입금액. */
  ytdContribution: number;
  /** 올해 매도 회수금액. */
  ytdRedemption: number;
  /** 올해 입금된 분배금. */
  ytdDistribution: number;
  /** 올해 매도로 확정된 손익 (연초 장부단가 대비). */
  ytdRealized: number;
  /** YTD수익(분배반영) — (현재포지션 + 올해회수 + 올해분배) − (연초 장부금액 + 올해납입). */
  ytdPnl: number | null;
  /** 투자 이후 전체 매도 차익 (평균취득단가 대비). */
  cumulativeRealized: number;
  /** 투자 이후 전체 분배금. */
  cumulativeDistribution: number;
  /** 현재포지션 − 잔여원금. 아직 들고 있는 몫의 미실현 손익. */
  unrealizedPnl: number | null;
  /** 누적수익 — 미실현 + 전체 실현 + 전체 분배금. */
  cumulativePnl: number | null;
}

const EPS = 1e-9;

/**
 * 최초 납입 행에서 기준가 단위를 역산한다.
 *   금액 = 좌수 × 기준가 / base  →  base = 기준가 × 좌수 / 금액
 * 소수 오차가 있으니 1 과 1000 중 가까운 쪽으로 스냅한다. 판단할 근거가 없으면 1000.
 */
export function inferUnitBase(txns: VfTxn[]): number {
  const first = txns.find(
    (t) =>
      t.type === "CONTRIBUTION" &&
      t.units !== null &&
      Math.abs(t.units) > EPS &&
      t.navPerUnit !== null &&
      t.navPerUnit > EPS &&
      t.amount > EPS,
  );
  if (!first) return 1000;
  const raw = (first.navPerUnit as number) * (first.units as number) / first.amount;
  return Math.abs(raw - 1) < Math.abs(raw - 1000) ? 1 : 1000;
}

/** 거래일 문자열(YYYY-MM-DD)의 연도. */
function yearOf(isoDate: string): number {
  return Number(isoDate.slice(0, 4));
}

export function computeVfMetrics(
  input: VfInvestmentInput,
  /** 기준 연도 — YTD 를 어느 해로 볼지. 기본은 오늘(KST) 기준 연도. */
  year = currentKstYear(),
): VfMetrics {
  const { unitBase, openingNavPerUnit, currentNavPerUnit, txns } = input;

  let principal = 0;
  let contributedUnits = 0;
  let redeemedUnits = 0;
  let cumulativeDistribution = 0;
  let ytdContribution = 0;
  let ytdContributedUnits = 0;
  let ytdRedemption = 0;
  let ytdRedeemedUnits = 0;
  let ytdDistribution = 0;
  let firstContributionDate: string | null = null;
  let lastTxnDate: string | null = null;

  for (const t of txns) {
    // 거래가 날짜순으로 들어온다는 보장이 없어 매번 비교한다 (YYYY-MM-DD 는 문자열 비교로 충분).
    if (lastTxnDate === null || t.txnDate > lastTxnDate) lastTxnDate = t.txnDate;
    if (
      t.type === "CONTRIBUTION" &&
      (firstContributionDate === null || t.txnDate < firstContributionDate)
    ) {
      firstContributionDate = t.txnDate;
    }
    const ytd = yearOf(t.txnDate) === year;
    if (t.type === "CONTRIBUTION") {
      principal += t.amount;
      contributedUnits += t.units ?? 0;
      if (ytd) {
        ytdContribution += t.amount;
        ytdContributedUnits += t.units ?? 0;
      }
    } else if (t.type === "REDEMPTION") {
      redeemedUnits += Math.abs(t.units ?? 0);
      if (ytd) {
        ytdRedemption += t.amount;
        ytdRedeemedUnits += Math.abs(t.units ?? 0);
      }
    } else {
      cumulativeDistribution += t.amount;
      if (ytd) ytdDistribution += t.amount;
    }
  }

  const avgCostPerUnit = contributedUnits > EPS ? principal / contributedUnits : null;
  const remainingUnits = contributedUnits - redeemedUnits;
  const remainingPrincipal =
    avgCostPerUnit === null ? principal : remainingUnits * avgCostPerUnit;

  // 누적 실현손익은 평균취득단가 대비로 센다 (투자 이후 전체 성과).
  let cumulativeRealized = 0;
  if (avgCostPerUnit !== null) {
    for (const t of txns) {
      if (t.type !== "REDEMPTION") continue;
      cumulativeRealized += t.amount - Math.abs(t.units ?? 0) * avgCostPerUnit;
    }
  }

  // 연초 단가가 없는 펀드(올해 신규 투자 등)는 원금을 장부금액으로 본다.
  const bookAmountFromPrincipal = openingNavPerUnit === null;
  const bookPerUnit =
    openingNavPerUnit === null ? avgCostPerUnit : openingNavPerUnit / unitBase;
  const bookAmount = bookAmountFromPrincipal
    ? remainingPrincipal
    : remainingUnits * (bookPerUnit as number);

  const currentPosition =
    currentNavPerUnit === null ? null : (remainingUnits * currentNavPerUnit) / unitBase;

  const valuationPnl = currentPosition === null ? null : currentPosition - bookAmount;
  const unrealizedPnl =
    currentPosition === null ? null : currentPosition - remainingPrincipal;

  // YTD 는 연초 대비 증감이다.
  //   YTD = (현재포지션 + 올해 회수 + 올해 분배) − (연초 장부금액 + 올해 납입)
  // 로트 추적 없이도 정확하다. 올해 중간에 추가 납입했거나 일부 매도했어도 맞는다
  // (추가 납입분은 연초 단가가 아니라 실제 납입금액을 원가로 본다).
  const openingUnits = contributedUnits - ytdContributedUnits - (redeemedUnits - ytdRedeemedUnits);
  const openingBookAmount =
    bookPerUnit === null ? openingUnits : openingUnits * bookPerUnit;
  const ytdPnl =
    currentPosition === null
      ? null
      : currentPosition + ytdRedemption + ytdDistribution - openingBookAmount - ytdContribution;
  // 올해 매도로 확정된 몫 (연초 장부단가 대비). YTD 합계의 내역으로만 쓴다.
  const ytdRealized =
    bookPerUnit === null ? 0 : ytdRedemption - ytdRedeemedUnits * bookPerUnit;

  const cumulativePnl =
    unrealizedPnl === null
      ? null
      : unrealizedPnl + cumulativeRealized + cumulativeDistribution;

  return {
    firstContributionDate,
    lastTxnDate,
    principal,
    contributedUnits,
    redeemedUnits,
    remainingUnits,
    avgCostPerUnit,
    remainingPrincipal,
    bookAmount,
    bookAmountFromPrincipal,
    currentPosition,
    valuationPnl,
    openingUnits,
    openingBookAmount,
    ytdContribution,
    ytdRedemption,
    ytdDistribution,
    ytdRealized,
    ytdPnl,
    cumulativeRealized,
    cumulativeDistribution,
    unrealizedPnl,
    cumulativePnl,
  };
}

/** 오늘(KST) 연도. 서버가 UTC 라 그냥 getFullYear 를 쓰면 연말연시에 한 해 밀린다. */
export function currentKstYear(): number {
  return new Date(Date.now() + 9 * 3600_000).getUTCFullYear();
}

/** 오늘(KST) YYYY-MM-DD. 서버에서 계산해 화면에 내려 준다 (클라이언트에서 또 구하면 하이드레이션 불일치). */
export function currentKstDate(): string {
  return new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
}

/** 합계 행 — 각 항목을 단순 합산하되, 비어 있는 값은 빠뜨리지 않고 null 로 전파한다. */
export function sumVfMetrics(rows: VfMetrics[]): VfMetrics {
  const sum = (pick: (m: VfMetrics) => number) => rows.reduce((a, m) => a + pick(m), 0);
  // 하나라도 단가 미입력이면 합계도 미확정으로 둔다 (일부만 더해 놓고 총계처럼 보이면 오독).
  const sumOrNull = (pick: (m: VfMetrics) => number | null) =>
    rows.some((m) => pick(m) === null)
      ? null
      : rows.reduce((a, m) => a + (pick(m) as number), 0);

  // 합계 행의 투자일자는 가장 이른 납입일, 마지막 거래일은 가장 최근 거래일.
  const minDate = (pick: (m: VfMetrics) => string | null) =>
    rows.reduce<string | null>((acc, m) => {
      const v = pick(m);
      return v !== null && (acc === null || v < acc) ? v : acc;
    }, null);
  const maxDate = (pick: (m: VfMetrics) => string | null) =>
    rows.reduce<string | null>((acc, m) => {
      const v = pick(m);
      return v !== null && (acc === null || v > acc) ? v : acc;
    }, null);

  return {
    firstContributionDate: minDate((m) => m.firstContributionDate),
    lastTxnDate: maxDate((m) => m.lastTxnDate),
    principal: sum((m) => m.principal),
    contributedUnits: sum((m) => m.contributedUnits),
    redeemedUnits: sum((m) => m.redeemedUnits),
    remainingUnits: sum((m) => m.remainingUnits),
    avgCostPerUnit: null,
    remainingPrincipal: sum((m) => m.remainingPrincipal),
    bookAmount: sum((m) => m.bookAmount),
    bookAmountFromPrincipal: rows.some((m) => m.bookAmountFromPrincipal),
    currentPosition: sumOrNull((m) => m.currentPosition),
    valuationPnl: sumOrNull((m) => m.valuationPnl),
    openingUnits: sum((m) => m.openingUnits),
    openingBookAmount: sum((m) => m.openingBookAmount),
    ytdContribution: sum((m) => m.ytdContribution),
    ytdRedemption: sum((m) => m.ytdRedemption),
    ytdDistribution: sum((m) => m.ytdDistribution),
    ytdRealized: sum((m) => m.ytdRealized),
    ytdPnl: sumOrNull((m) => m.ytdPnl),
    cumulativeRealized: sum((m) => m.cumulativeRealized),
    cumulativeDistribution: sum((m) => m.cumulativeDistribution),
    unrealizedPnl: sumOrNull((m) => m.unrealizedPnl),
    cumulativePnl: sumOrNull((m) => m.cumulativePnl),
  };
}
