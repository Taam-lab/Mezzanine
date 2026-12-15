"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import {
  AlertTriangle,
  TrendingUp,
  TrendingDown,
  Activity,
  Briefcase,
  Bell,
  RefreshCw,
  Newspaper,
  ChartPie,
  FileText,
  ExternalLink,
  X,
  Clock,
} from "lucide-react";
import Link from "next/link";
import {
  formatPercent,
  formatDateTime,
  formatKRWShort,
  formatTodayKST,
  SEVERITY_LABEL,
  startOfTodayKST,
} from "@/lib/utils";
import { notifyAlertsChanged } from "@/lib/alertEvents";
import type { VfUnderlying } from "@/lib/ventureUnderlyingsQuery";

interface DashboardStats {
  totalPositions: number;
  topRisers: Mover[];
  topFallers: Mover[];
}

interface DbAlertItem {
  id: string;
  title: string;
  severity: string;
  createdAt: string;
  // Prisma 는 미설정 컬럼을 null 로 준다 (undefined 아님) — 서버 컴포넌트에서
  // 그대로 내려오므로 null 을 허용해야 한다.
  sourceUrl?: string | null;
  metadata?: string | null;
  position?: { assetName: string };
}

interface Mover {
  id: string;
  assetName: string;
  underlyingCompanyName: string;
  underlyingTicker: string;
  changeRate: number | null;
  currentPrice: number | null;
  currentConversionPrice: number | null;
}

interface FeedItem {
  title: string;
  url: string;
  date: string;
  isoDate: string;
  source?: string;
  ticker: string;
  companyName: string;
}

interface UiAlert {
  id?: string; // DB 알림만 있음 — 삭제 대상
  severity: "CRITICAL" | "WARNING" | "INFO";
  title: string;
  url?: string;
  date: string; // 표시용
  isoDate: string; // 정렬용
  kind: "disclosure" | "price" | "db";
  ticker?: string;
}

interface PositionSlim {
  id: string;
  assetName: string;
  underlyingTicker: string;
  underlyingCompanyName: string;
  currentConversionPrice: number | null;
  investmentAmount: string | null;
  exitedAmount: string | null;
  putOptionStartDate: string | null;
  putOptionEndDate: string | null;
  putOptionSchedule: string | null;
  isActive: boolean;
}

/**
 * 오늘 날짜가 어느 풋옵션 회차 안에 있으면 그 회차 (from, to) 반환.
 *
 * 우선순위:
 *   1. 회차별 스케줄 JSON 이 있으면 → 오늘 포함된 row 만 매칭 (없으면 null 반환)
 *      스케줄이 있다는 건 파싱이 성공했다는 뜻 → 매칭 실패 = 진짜 현재 행사 불가.
 *      putOptionStartDate/EndDate 는 스케줄의 첫/마지막 회차를 aggregate 한 값이라
 *      "전체 lifetime" 이지 "현재 회차" 가 아님. 폴백에 쓰면 잘못된 범위가 뜸.
 *   2. 스케줄이 없는 옛 종목(파싱 실패) 만 start/end 폴백 사용, 그것도 range <= 62일
 *      일 때만 (한 회차로 볼 만한 길이). 60+ 일이면 lifetime 이라 신뢰 못 함.
 */
function currentPutWindow(p: PositionSlim): { from: string; to: string } | null {
  const today = startOfTodayKST();
  if (p.putOptionSchedule) {
    try {
      const rows = JSON.parse(p.putOptionSchedule) as Array<{ from: string; to: string }>;
      for (const r of rows) {
        const from = new Date(r.from);
        const to = new Date(r.to);
        if (today >= from && today <= to) return r;
      }
    } catch {
      // ignore
    }
    return null; // 스케줄이 있는데 매칭 실패 = 현재 행사 불가 (start/end 폴백 안 함)
  }
  if (p.putOptionStartDate && p.putOptionEndDate) {
    const from = new Date(p.putOptionStartDate);
    const to = new Date(p.putOptionEndDate);
    if (today >= from && today <= to) {
      const days = Math.round((to.getTime() - from.getTime()) / (1000 * 60 * 60 * 24));
      if (days <= 62) {
        return { from: p.putOptionStartDate, to: p.putOptionEndDate };
      }
    }
  }
  return null;
}

/**
 * DB 알림 행을 화면용 알림으로 변환.
 * metadata.eventAt (공시 접수일 등) 이 있으면 표시·정렬에 우선 사용하고,
 * 없으면 createdAt (DB 저장 시각) 으로 폴백.
 */
function toUiAlert(a: DbAlertItem): UiAlert {
  let eventAt: string | null = null;
  if (a.metadata) {
    try {
      const meta = JSON.parse(a.metadata) as { eventAt?: string };
      if (meta.eventAt) eventAt = meta.eventAt;
    } catch {
      // ignore
    }
  }
  const displayIso = eventAt ?? a.createdAt;
  return {
    id: a.id,
    severity: (["CRITICAL", "WARNING", "INFO"].includes(a.severity)
      ? a.severity
      : "INFO") as "CRITICAL" | "WARNING" | "INFO",
    title: a.title,
    url: a.sourceUrl ?? undefined,
    date: formatDateTime(displayIso),
    isoDate: displayIso,
    kind: "db",
  };
}

/**
 * 지금이 한국 증시 정규장 시간인지 (평일 09:00~15:30 KST).
 *
 * 장 시작 전이나 마감 후에 네이버를 조회하면 직전 거래일의 종가와 그때의
 * 등락률이 그대로 돌아온다. 그걸 실시간 시세로 믿고 알림을 만들면, 어제 -10%
 * 하락한 종목이 오늘 아침 07:38 에 "새 급락 알림" 으로 다시 뜬다 (dedup 은
 * KST 자정에 리셋되므로 매일 아침 반복됐다).
 *
 * 장중이 아니면 새 가격 알림을 만들지 않는다. 장중에 이미 저장된 알림은
 * DB 에서 그대로 내려오므로 화면에서 사라지지는 않는다.
 *
 * 공휴일까지는 요일로 가릴 수 없어서, 서버 쪽에 동일 수치 재발송을 막는
 * 2차 방어를 함께 뒀다 (api/alerts 의 title 기반 48시간 dedup).
 */
function isKoreanMarketOpen(now: Date): boolean {
  // UTC 에 +9h 를 더해 KST 벽시계를 getUTC* 로 읽는다 (실행 환경 TZ 에 무관).
  const kst = new Date(now.getTime() + 9 * 3600_000);
  const day = kst.getUTCDay(); // 0=일, 6=토
  if (day === 0 || day === 6) return false;
  const minutes = kst.getUTCHours() * 60 + kst.getUTCMinutes();
  return minutes >= 9 * 60 && minutes <= 15 * 60 + 30;
}

/**
 * 같은 사건을 가리키는 알림을 하나로 합친다.
 *
 * 한 공시가 두 경로로 들어온다: 피드 스크랩이 방금 만든 것과, 이전 스캔에서
 * 이미 DB 에 저장돼 내려온 것. 키는 sourceUrl(공시의 rcpNo) 이고, 없으면
 * 제목+심각도로 본다.
 *
 * 같은 키가 겹치면 id 가 있는 쪽(=DB 행)을 남긴다. 화면의 삭제 버튼이 id 로
 * 동작하므로, 피드 쪽을 남기면 지울 수 없는 알림이 된다.
 */
function dedupeAlerts(list: UiAlert[]): UiAlert[] {
  const byKey = new Map<string, UiAlert>();
  for (const a of list) {
    const key = a.url ? `url:${a.url}` : `t:${a.severity}:${a.title}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, a);
      continue;
    }
    // 둘 중 id 가 있는 쪽 우선, 둘 다 있거나 둘 다 없으면 먼저 온 것 유지
    if (!prev.id && a.id) byKey.set(key, a);
  }
  return Array.from(byKey.values());
}

/**
 * 피드 API 용 "티커:회사명" 목록. 활성 종목만, 티커당 첫 이름.
 * 피드 응답은 URL 단위로 CDN 캐시(s-maxage=90)되므로 같은 입력이면 같은 문자열이
 * 나와야 한다 — 시작 시점과 로드 후 경로가 이 함수 하나를 쓴다.
 */
function feedTickerEntries(positions: PositionSlim[]): { tickers: string[]; entries: string } {
  const tickerNameMap = new Map<string, string>();
  for (const p of positions) {
    if (!p.isActive || !/^\d{6}$/.test(p.underlyingTicker)) continue;
    if (!tickerNameMap.has(p.underlyingTicker)) {
      tickerNameMap.set(p.underlyingTicker, p.underlyingCompanyName);
    }
  }
  return {
    tickers: Array.from(tickerNameMap.keys()),
    entries: Array.from(tickerNameMap.entries())
      .map(([t, n]) => `${t}:${encodeURIComponent(n)}`)
      .join(","),
  };
}

/**
 * 대시보드. positions/alerts 는 서버 컴포넌트(page.tsx)가 DB 에서 직접 읽어
 * props 로 내려주므로 첫 화면에 요약 타일·풋 카드·알림이 이미 채워져 있다.
 * 클라이언트는 느린 외부 데이터(네이버 시세, 뉴스/공시 피드)만 이어서 붙인다.
 */
/**
 * 주가 급등락 알림 기준 (KST 장중에만 생성).
 *  - 긴급(CRITICAL): ±20% 이상
 *  - 중요(WARNING):  ±10% 이상
 * worker/jobs/poll_prices.py 도 같은 기준을 쓴다 — 한쪽만 고치면 같은 사건이
 * 두 심각도로 들어온다.
 */
const PRICE_URGENT_PCT = 20;
const PRICE_IMPORTANT_PCT = 10;

export default function DashboardClient({
  initialPositions,
  initialAlerts,
  vfUnderlyings = [],
}: {
  initialPositions: PositionSlim[];
  initialAlerts: DbAlertItem[];
  /** 코벤펀드 명세부의 기초자산 종목 (평가금액 큰 순) */
  vfUnderlyings?: VfUnderlying[];
}) {
  const router = useRouter();
  const [stats, setStats] = useState<DashboardStats | null>(() =>
    initialPositions.length > 0
      ? { totalPositions: initialPositions.length, topRisers: [], topFallers: [] }
      : null,
  );
  // 서버가 이미 요약을 채워줬으면 첫 렌더에서 스피너를 띄우지 않는다.
  const [loading, setLoading] = useState(initialPositions.length === 0);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [news, setNews] = useState<FeedItem[]>([]);
  const [disclosures, setDisclosures] = useState<FeedItem[]>([]);
  const [feedsLoading, setFeedsLoading] = useState(false);
  const [vfNews, setVfNews] = useState<FeedItem[]>([]);
  const [vfDisclosures, setVfDisclosures] = useState<FeedItem[]>([]);
  const [vfLoading, setVfLoading] = useState(vfUnderlyings.length > 0);
  const [alertList, setAlertList] = useState<UiAlert[]>(() =>
    initialAlerts.map(toUiAlert),
  );
  const [positions, setPositions] = useState<PositionSlim[]>(initialPositions);
  const [livePrices, setLivePrices] = useState<Record<string, number>>({});

  // 코벤펀드 기초자산 공시·뉴스.
  // 보유 종목 피드가 먼저 자리를 잡은 뒤에 가져온다 — 둘을 동시에 쏘면 느린 쪽이
  // 앞쪽 화면까지 붙잡는다. 이 섹션은 화면 맨 아래라 조금 늦게 채워져도 된다.
  const vfEntries = useMemo(
    () =>
      vfUnderlyings
        .map((u) => `${u.ticker}:${encodeURIComponent(u.name)}`)
        .join(","),
    [vfUnderlyings],
  );
  useEffect(() => {
    if (!vfEntries) {
      setVfLoading(false);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      fetch(`/api/dashboard/feed?tickers=${vfEntries}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { news?: FeedItem[]; disclosures?: FeedItem[] } | null) => {
          if (cancelled || !d) return;
          setVfNews(d.news ?? []);
          setVfDisclosures(d.disclosures ?? []);
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setVfLoading(false);
        });
    }, 1200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [vfEntries]);

  /** 공시를 아직 가져올 수 없는 종목 수 (DART 기업고유번호 미확보) */
  const vfNoCorpCode = useMemo(
    () => vfUnderlyings.filter((u) => !u.hasCorpCode).length,
    [vfUnderlyings],
  );

  /** 종목코드 → 그 종목을 담고 있는 펀드 이름 */
  const vfFundsByTicker = useMemo(
    () => new Map(vfUnderlyings.map((u) => [u.ticker, u.funds])),
    [vfUnderlyings],
  );

  // 헤더 뱃지 재계산 + 30초 라우터 캐시에 남은 옛 대시보드(삭제한 알림 포함) 폐기.
  // 화면 state 는 이미 지웠으므로 refresh 로 props 가 바뀌어도 보이는 건 그대로다.
  function afterAlertsDeleted() {
    notifyAlertsChanged();
    router.refresh();
  }

  async function deleteAlert(alertId: string) {
    try {
      const res = await fetch(`/api/alerts?id=${alertId}`, { method: "DELETE" });
      if (!res.ok) return;
      setAlertList((prev) => prev.filter((a) => a.id !== alertId));
      afterAlertsDeleted();
    } catch {
      // ignore
    }
  }

  async function clearAllAlerts() {
    if (!confirm("모든 알림을 삭제하시겠습니까?")) return;
    try {
      const res = await fetch("/api/alerts?all=true", { method: "DELETE" });
      if (!res.ok) return;
      setAlertList([]);
      afterAlertsDeleted();
    } catch {
      // ignore
    }
  }

  // 대시보드 로드 전략:
  //   0) sessionStorage 캐시가 있으면 즉시 렌더 (0ms 체감) → 뒤에서 refresh
  //   1) positions (수백 ms) → 요약 타일 즉시
  //   2) prices + DB alerts 병렬 → 시세/알림
  //   3) 뉴스/공시 feed (백그라운드) → 하단 카드 + 공시 알림 병합 + DB 저장
  async function loadDashboard(opts?: { forceRefresh?: boolean }) {
    const forceRefresh = opts?.forceRefresh ?? false;

    // Step 0: 캐시 hydrate (강제 새로고침이 아닐 때만)
    //
    // positions/stats/alertList 는 더 이상 캐시에서 복원하지 않는다 — 서버 컴포넌트가
    // 요청 시점에 DB 에서 읽은 최신값을 이미 초기 state 로 넣어줬으므로, 이전 방문의
    // 캐시로 덮으면 오히려 옛 데이터가 보인다.
    // 캐시는 서버가 줄 수 없는 것(외부 API 유래: 뉴스/공시 피드, 네이버 시세)에만 쓴다.
    if (!forceRefresh && typeof window !== "undefined") {
      const cached = sessionStorage.getItem("dashboardCache");
      if (cached) {
        try {
          const c = JSON.parse(cached) as {
            livePrices?: Record<string, number>;
            news?: FeedItem[];
            disclosures?: FeedItem[];
            ts?: number;
          };
          if (c.livePrices) setLivePrices(c.livePrices);
          if (c.news) setNews(c.news);
          if (c.disclosures) setDisclosures(c.disclosures);
          if (c.ts) setLastUpdated(new Date(c.ts));
        } catch {
          // ignore
        }
      }
    }

    setLoading((prev) => prev && true);
    setFeedsLoading(true);
    try {
      // 통합 init: positions + alerts + Naver 시세를 서버에서 병렬로 처리.
      // 클라이언트 왕복 3번 → 1번, lambda 콜드스타트 3번 → 1번.
      // 힌트 티커(sessionStorage 캐시)를 넘기면 서버가 positions/alerts 조회와 시세 조회를 진짜 병렬로 실행.
      const hintedRaw =
        typeof window !== "undefined"
          ? sessionStorage.getItem("positionTickers")
          : null;
      let hintedTickerList: string[] = [];
      try {
        hintedTickerList = hintedRaw ? (JSON.parse(hintedRaw) as string[]) : [];
      } catch {
        hintedTickerList = [];
      }
      const tickerHint =
        hintedTickerList.length > 0 ? `&tickers=${hintedTickerList.join(",")}` : "";

      // 힌트 티커+회사명 캐시가 있으면 feed도 init과 동시에 시작 → 전체 wall clock 단축
      const hintedNameEntriesRaw =
        typeof window !== "undefined"
          ? sessionStorage.getItem("positionTickerNames")
          : null;
      // 캐시버스터 없이 호출 — feed 응답은 s-maxage=90 CDN 캐시가 걸려 있어서
      // 같은 URL 재요청은 엣지에서 즉시 반환됨 (강제 새로고침 때만 우회).
      const feedBuster = forceRefresh ? `&t=${Date.now()}` : "";
      // 뉴스/공시 피드는 시세와 동시에 시작한다. 서버가 종목을 이미 내려줬으면 그걸로
      // 티커를 알 수 있다 — 예전엔 sessionStorage 힌트가 없는 첫 방문에서 시세 응답을
      // 다 기다린 뒤에야 피드를 요청해서 두 외부 호출이 직렬로 쌓였다.
      const earlyFeedEntries = forceRefresh
        ? null
        : initialPositions.length > 0
          ? feedTickerEntries(initialPositions).entries || null
          : hintedNameEntriesRaw;
      const preFeedPromise = earlyFeedEntries
        ? fetch(`/api/dashboard/feed?tickers=${earlyFeedEntries}`)
            .then((r) => r.json())
            .catch(() => null)
        : Promise.resolve(null);

      // 첫 로드에서는 서버가 내려준 positions/alerts 를 그대로 쓰고, 느린 외부
      // 데이터(시세)만 따로 받는다 — init 왕복이 통째로 사라진다.
      // 새로고침 버튼(forceRefresh)일 때만 DB 까지 다시 읽는다.
      const useServerData = !forceRefresh && initialPositions.length > 0;

      let positions: PositionSlim[];
      let dbAlertRes: DbAlertItem[];
      let quotes: Record<string, { price?: number; changeRate?: number }>;

      if (useServerData) {
        positions = initialPositions;
        dbAlertRes = initialAlerts;
        const tickerList = Array.from(
          new Set(
            initialPositions
              .filter((p) => p.isActive && /^\d{6}$/.test(p.underlyingTicker))
              .map((p) => p.underlyingTicker),
          ),
        );
        const priceRes = tickerList.length
          ? await fetch(
              `/api/prices?tickers=${tickerList.join(",")}&save=false&t=${Date.now()}`,
              { cache: "no-store" },
            )
              .then((r) => r.json())
              .catch(() => ({ quotes: {} }))
          : { quotes: {} };
        quotes =
          (priceRes as { quotes?: Record<string, { price?: number; changeRate?: number }> })
            .quotes ?? {};
      } else {
        const initRes = await fetch(`/api/dashboard/init?t=${Date.now()}${tickerHint}`, {
          cache: "no-store",
        });
        const init = (await initRes.json()) as {
          positions: PositionSlim[];
          alerts: DbAlertItem[];
          quotes: Record<string, { price?: number; changeRate?: number }>;
          tickers: string[];
        };
        positions = init.positions;
        dbAlertRes = init.alerts;
        quotes = init.quotes ?? {};
      }

      const { tickers, entries: tickerNameEntries } = feedTickerEntries(positions);

      // 티커 & 티커:이름 캐시 저장 (다음 로드시 init/feed 힌트로 활용)
      if (tickers.length > 0 && typeof window !== "undefined") {
        try {
          sessionStorage.setItem("positionTickers", JSON.stringify(tickers));
          sessionStorage.setItem("positionTickerNames", tickerNameEntries);
        } catch {
          // ignore
        }
      }

      setPositions(positions);
      // 티커별 현재가 map (풋 카드 패리티 계산에 사용)
      const priceMap: Record<string, number> = {};
      for (const [t, q] of Object.entries(quotes)) {
        if (typeof q?.price === "number") priceMap[t] = q.price;
      }
      // 부분 실패 시 직전 값 유지 (풋 카드 패리티가 "-" 로 깜빡이지 않게).
      setLivePrices((prev) => ({ ...prev, ...priceMap }));
      setStats({ totalPositions: positions.length, topRisers: [], topFallers: [] });
      setLastUpdated(new Date());
      setLoading(false);

      // 활성 종목 + 시세 join
      const withQuotes: Mover[] = positions
        .filter((p) => p.isActive)
        .map((p) => {
          const q = quotes[p.underlyingTicker];
          return {
            id: p.id,
            assetName: p.assetName,
            underlyingCompanyName: p.underlyingCompanyName,
            underlyingTicker: p.underlyingTicker,
            changeRate: q?.changeRate ?? null,
            currentPrice: q?.price ?? null,
            currentConversionPrice: p.currentConversionPrice,
          };
        });

      // 상승 상위 5, 하락 상위 5
      const topRisers = withQuotes
        .filter((m) => (m.changeRate ?? 0) > 0)
        .sort((a, b) => (b.changeRate ?? 0) - (a.changeRate ?? 0))
        .slice(0, 5);
      const topFallers = withQuotes
        .filter((m) => (m.changeRate ?? 0) < 0)
        .sort((a, b) => (a.changeRate ?? 0) - (b.changeRate ?? 0))
        .slice(0, 5);

      const priceAlerts: UiAlert[] = [];
      const nowIso = new Date().toISOString();
      // 장외 시간의 시세는 직전 거래일 종가다. 그걸로 알림을 만들면 어제 등락이
      // 오늘 아침 새 알림으로 되풀이된다 — 장중에만 생성한다.
      const marketOpen = isKoreanMarketOpen(new Date());
      for (const p of positions) {
        if (!marketOpen) break;
        if (!p.isActive) continue;
        const q = quotes[p.underlyingTicker];
        const rate = q?.changeRate;
        if (rate === undefined || rate === null || !Number.isFinite(rate)) continue;
        const abs = Math.abs(rate);
        if (abs >= PRICE_URGENT_PCT) {
          priceAlerts.push({
            severity: "CRITICAL",
            title: `[${p.underlyingCompanyName}] 주가 ${rate >= 0 ? "+" : ""}${rate.toFixed(2)}% ${rate >= 0 ? "급등" : "급락"}`,
            date: formatDateTime(new Date()),
            isoDate: nowIso,
            kind: "price",
            ticker: p.underlyingTicker,
            url: `/positions/${p.id}`,
          });
        } else if (abs >= PRICE_IMPORTANT_PCT) {
          priceAlerts.push({
            severity: "WARNING",
            title: `[${p.underlyingCompanyName}] 주가 ${rate >= 0 ? "+" : ""}${rate.toFixed(2)}%`,
            date: formatDateTime(new Date()),
            isoDate: nowIso,
            kind: "price",
            ticker: p.underlyingTicker,
            url: `/positions/${p.id}`,
          });
        }
      }

      const dbAlerts: UiAlert[] = dbAlertRes.map(toUiAlert);

      setStats({ totalPositions: positions.length, topRisers, topFallers });
      setAlertList(
        [...priceAlerts, ...dbAlerts].sort((a, b) =>
          a.isoDate < b.isoDate ? 1 : a.isoDate > b.isoDate ? -1 : 0,
        ),
      );

      // 가격 알림 DB 저장 (POST /api/alerts, dedup 60분 윈도우)
      if (priceAlerts.length > 0) {
        const posByTicker = new Map(positions.map((p) => [p.underlyingTicker, p.id]));
        fetch("/api/alerts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            alerts: priceAlerts.map((a) => ({
              positionId: a.ticker ? posByTicker.get(a.ticker) ?? null : null,
              alertType: "PRICE_MOVE",
              severity: a.severity,
              title: a.title,
              dedupWithinMinutes: 60,
            })),
          }),
        })
          .then((r) => r.json())
          .then((d: { created?: number }) => {
            if (d?.created) notifyAlertsChanged();
          })
          .catch(() => {});
      }

      // Step 3: 뉴스/공시 — 힌트로 이미 시작한 preFeedPromise 재사용, 없으면 지금 시작
      if (tickers.length === 0) {
        setFeedsLoading(false);
        return;
      }
      const preFeed = await preFeedPromise;
      const feedPromise: Promise<unknown> = preFeed
        ? Promise.resolve(preFeed)
        : fetch(`/api/dashboard/feed?tickers=${tickerNameEntries}${feedBuster}`)
            .then((r) => r.json())
            .catch(() => null);

      feedPromise
        .then((feedRes) => {
          if (!feedRes) {
            setFeedsLoading(false);
            return;
          }
          const feedData = feedRes as {
            news: FeedItem[];
            disclosures: FeedItem[];
            alerts: Array<{
              severity: "CRITICAL" | "WARNING" | "INFO";
              title: string;
              url?: string;
              date: string;
              isoDate: string;
              ticker: string;
            }>;
          };
          const disclosureAlerts: UiAlert[] = (feedData.alerts ?? []).map((a) => ({
            severity: a.severity,
            title: a.title,
            url: a.url,
            date: a.date,
            isoDate: a.isoDate,
            kind: "disclosure",
            ticker: a.ticker,
          }));
          setNews(feedData.news ?? []);
          setDisclosures(feedData.disclosures ?? []);
          // 피드에서 막 감지한 공시 알림과, 이전 스캔에서 이미 DB 에 저장된 같은
          // 공시가 둘 다 목록에 들어가 한 건이 두 번 보였다 (날짜 형식이 달라서
          // 티가 났다 — DB 쪽은 formatDateTime, 피드 쪽은 스크랩 원문 문자열).
          // sourceUrl 로 합치고, id 가 있는 DB 쪽을 남긴다 (삭제 버튼이 id 를 쓴다).
          const mergedAlerts = dedupeAlerts([
            ...priceAlerts,
            ...dbAlerts,
            ...disclosureAlerts,
          ]).sort((a, b) => (a.isoDate < b.isoDate ? 1 : a.isoDate > b.isoDate ? -1 : 0));
          setAlertList(mergedAlerts);

          // 세션 캐시 저장 (다음 진입시 즉시 렌더)
          try {
            sessionStorage.setItem(
              "dashboardCache",
              JSON.stringify({
                // 외부 API 유래 데이터만 캐시한다. positions/stats/alertList 는
                // 서버 렌더가 매 요청 최신값을 주므로 캐시할 이유가 없다.
                livePrices: priceMap,
                news: feedData.news ?? [],
                disclosures: feedData.disclosures ?? [],
                ts: Date.now(),
              }),
            );
          } catch {
            // storage full 등 무시
          }

          // 공시 알림 DB 저장 (sourceUrl 기반 dedup — 같은 rcpNo는 한 번만 저장됨)
          //   eventAt = 공시 접수일 (feed의 isoDate). Alert.metadata 에 저장되어 UI 가 표시 시각으로 사용.
          if (disclosureAlerts.length > 0) {
            const posByTicker = new Map(positions.map((p) => [p.underlyingTicker, p.id]));
            fetch("/api/alerts", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                alerts: disclosureAlerts.map((a) => ({
                  positionId: a.ticker ? posByTicker.get(a.ticker) ?? null : null,
                  alertType: "DISCLOSURE",
                  severity: a.severity,
                  title: a.title,
                  sourceUrl: a.url,
                  eventAt: a.isoDate,
                })),
              }),
            })
              .then((r) => r.json())
              .then((d: { created?: number }) => {
                if (d?.created) notifyAlertsChanged();
              })
              .catch(() => {});
          }
        })
        .catch(() => {})
        .finally(() => setFeedsLoading(false));

      // 전환가액 조정 공시 스캔 (백그라운드 fire-and-forget).
      // DART 스크래핑이 무거워서 30분에 1번만 트리거 (sessionStorage 타임스탬프).
      const lastScan = Number(sessionStorage.getItem("adjustScanAt") ?? 0);
      if (forceRefresh || Date.now() - lastScan > 30 * 60 * 1000) {
        sessionStorage.setItem("adjustScanAt", String(Date.now()));
        fetch(`/api/dashboard/process-adjustments?t=${Date.now()}`, {
          cache: "no-store",
        }).catch(() => {});
      }
    } catch {
      setLoading(false);
      setFeedsLoading(false);
    }
  }

  useEffect(() => {
    loadDashboard();
  }, []);

  const severityBadge = (severity: string) => {
    const map: Record<string, "critical" | "warning" | "info"> = {
      CRITICAL: "critical",
      WARNING: "warning",
      INFO: "info",
    };
    return map[severity] || "neutral";
  };

  const critical = alertList.filter((a) => a.severity === "CRITICAL");
  const warning = alertList.filter((a) => a.severity === "WARNING");
  const info = alertList.filter((a) => a.severity === "INFO");
  const recent = alertList.slice(0, 10);

  return (
    <div className="space-y-6">
      {/* 헤더 */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-gray-900">대시보드</h1>
          {lastUpdated && (
            <p className="text-xs text-gray-500 mt-0.5">
              마지막 업데이트: {formatDateTime(lastUpdated)}
            </p>
          )}
        </div>
        <button
          onClick={() => loadDashboard({ forceRefresh: true })}
          disabled={loading}
          className="flex items-center gap-2 px-3 py-2 text-sm text-gray-600 border border-gray-200 rounded-lg hover:bg-gray-50 disabled:opacity-50"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          새로고침
        </button>
      </div>

      {/* 요약 카드 */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <CardContent className="flex items-center gap-4">
            <div className="w-10 h-10 rounded-xl bg-blue-50 flex items-center justify-center">
              <Briefcase className="h-5 w-5 text-[#0A2A5E]" />
            </div>
            <div>
              <p className="text-xs text-gray-500">보유 종목</p>
              <p className="text-2xl font-bold text-gray-900 tabular-nums">
                {stats?.totalPositions ?? "-"}
              </p>
            </div>
          </CardContent>
        </Card>

        <Card className="border-red-100">
          <CardContent className="flex items-center gap-4">
            <div className="w-10 h-10 rounded-xl bg-red-50 flex items-center justify-center">
              <AlertTriangle className="h-5 w-5 text-red-600" />
            </div>
            <div>
              <p className="text-xs text-gray-500">긴급 알림</p>
              <p className="text-2xl font-bold text-red-600 tabular-nums">
                {loading ? "-" : critical.length}
              </p>
            </div>
          </CardContent>
        </Card>

        <Card className="border-yellow-100">
          <CardContent className="flex items-center gap-4">
            <div className="w-10 h-10 rounded-xl bg-yellow-50 flex items-center justify-center">
              <Activity className="h-5 w-5 text-yellow-600" />
            </div>
            <div>
              <p className="text-xs text-gray-500">중요 알림</p>
              <p className="text-2xl font-bold text-yellow-600 tabular-nums">
                {loading ? "-" : warning.length}
              </p>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex items-center gap-4">
            <div className="w-10 h-10 rounded-xl bg-gray-50 flex items-center justify-center">
              <Bell className="h-5 w-5 text-gray-600" />
            </div>
            <div>
              <p className="text-xs text-gray-500">일반 알림</p>
              <p className="text-2xl font-bold text-gray-900 tabular-nums">
                {loading ? "-" : info.length}
              </p>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* 풋옵션 행사 가능 종목 — 최근알림/변동TOP 위, 가로 전체 폭 */}
      {(() => {
        const exercisable = positions
          .filter((p) => p.isActive)
          .map((p) => ({ pos: p, win: currentPutWindow(p) }))
          .filter((r) => r.win !== null) as Array<{
          pos: PositionSlim;
          win: { from: string; to: string };
        }>;
        return (
          <Card className="border-red-100">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Clock className="h-4 w-4 text-red-600" />
                풋옵션 행사 가능 종목
                <span className="text-xs text-gray-400 font-normal ml-1">
                  (오늘 {formatTodayKST()})
                </span>
              </CardTitle>
              <span className="text-xs font-semibold text-red-600">
                {exercisable.length}건
              </span>
            </CardHeader>
            <CardContent className="py-3">
              {exercisable.length === 0 ? (
                <p className="text-xs text-gray-400">현재 행사 가능한 종목이 없습니다.</p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {exercisable.map(({ pos, win }) => {
                    const price = livePrices[pos.underlyingTicker];
                    const parity =
                      price && pos.currentConversionPrice
                        ? (price / pos.currentConversionPrice) * 100
                        : null;
                    // YYYY-MM-DD → YY.MM.DD
                    const shortDate = (iso: string) => {
                      const m = iso.match(/(\d{2})(\d{2})-(\d{2})-(\d{2})/);
                      return m ? `${m[2]}.${m[3]}.${m[4]}` : iso.slice(0, 10);
                    };
                    return (
                      <Link
                        key={pos.id}
                        href={`/positions/${pos.id}`}
                        className="flex items-center gap-3 px-3 py-2 rounded-lg bg-red-50 hover:bg-red-100 transition-colors border border-red-100"
                      >
                        <span className="text-sm font-semibold text-gray-900">
                          {pos.assetName}
                        </span>
                        <span className="text-xs text-gray-500 tabular-nums">
                          {/* 부분 Exit 가 있으면 잔여 원금 — 풋을 행사할 수 있는 건 남은 금액이다 */}
                          {pos.investmentAmount
                            ? formatKRWShort(
                                Number(pos.investmentAmount) - Number(pos.exitedAmount ?? 0),
                              )
                            : "-"}
                        </span>
                        <span
                          className={`text-xs tabular-nums font-medium ${
                            parity === null
                              ? "text-gray-400"
                              : parity >= 100
                                ? "text-green-600"
                                : parity >= 80
                                  ? "text-yellow-600"
                                  : "text-red-600"
                          }`}
                        >
                          {parity !== null ? `패리티 ${parity.toFixed(0)}%` : "패리티 -"}
                        </span>
                        <span className="text-xs text-red-700 tabular-nums font-medium">
                          {shortDate(win.from)} ~ {shortDate(win.to)}
                        </span>
                      </Link>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        );
      })()}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* 최근 알림 (긴급 + 경고 + 정보 병합, 시간 desc) */}
        <Card>
          <CardHeader>
            <CardTitle>최근 알림</CardTitle>
            <div className="flex items-center gap-3">
              <span className="text-xs text-gray-400 hidden sm:inline">
                주가 ±5% · 전일/당일 공시
              </span>
              {alertList.some((a) => a.id) && (
                <button
                  onClick={clearAllAlerts}
                  className="text-xs text-gray-500 hover:text-red-600"
                  title="모든 알림 삭제"
                >
                  전체 삭제
                </button>
              )}
            </div>
          </CardHeader>
          <div className="divide-y divide-gray-50 max-h-[420px] overflow-y-auto">
            {loading ? (
              <div className="px-5 py-8 text-center text-sm text-gray-400">불러오는 중...</div>
            ) : recent.length === 0 ? (
              <div className="px-5 py-8 text-center text-sm text-gray-400">알림이 없습니다</div>
            ) : (
              recent.map((alert, i) => {
                const inner = (
                  <div className="flex items-start gap-3 px-5 py-3 hover:bg-gray-50 transition-colors">
                    <Badge
                      variant={severityBadge(alert.severity)}
                      className="mt-0.5 flex-shrink-0"
                    >
                      {SEVERITY_LABEL[alert.severity] ?? alert.severity}
                    </Badge>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm text-gray-900 line-clamp-2">{alert.title}</p>
                      <p className="text-xs text-gray-400 mt-0.5">{alert.date}</p>
                    </div>
                  </div>
                );
                const body = alert.url ? (
                  alert.url.startsWith("/") ? (
                    <Link href={alert.url} className="flex-1 min-w-0">
                      {inner}
                    </Link>
                  ) : (
                    <a
                      href={alert.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex-1 min-w-0"
                    >
                      {inner}
                    </a>
                  )
                ) : (
                  <div className="flex-1 min-w-0">{inner}</div>
                );
                return (
                  <div key={alert.id ?? i} className="flex items-stretch group">
                    {body}
                    {alert.id && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          deleteAlert(alert.id!);
                        }}
                        className="px-3 flex items-center text-gray-300 hover:text-red-600 opacity-0 group-hover:opacity-100 transition-opacity"
                        title="알림 삭제"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </Card>

        {/* 주가 변동 TOP — 좌: 상승 상위 5, 우: 하락 상위 5 */}
        <Card>
          <CardHeader>
            <CardTitle>주가 변동 TOP 5</CardTitle>
            <Link href="/positions" className="text-xs text-[#0A2A5E] hover:underline">
              전체보기
            </Link>
          </CardHeader>
          {loading ? (
            <div className="px-5 py-8 text-center text-sm text-gray-400">불러오는 중...</div>
          ) : !stats || (stats.topRisers.length === 0 && stats.topFallers.length === 0) ? (
            <div className="px-5 py-8 text-center text-sm text-gray-400">
              등록된 종목이 없거나 시세를 조회할 수 없습니다.
            </div>
          ) : (
            <div className="grid grid-cols-2 divide-x divide-gray-100">
              {/* 상승 */}
              <div>
                <div className="px-4 py-2 text-xs font-semibold text-rise bg-red-50/40 flex items-center gap-1">
                  <TrendingUp className="h-3 w-3" />
                  상승
                </div>
                <div className="divide-y divide-gray-50">
                  {stats.topRisers.length === 0 ? (
                    <p className="px-4 py-6 text-center text-xs text-gray-400">
                      상승 종목 없음
                    </p>
                  ) : (
                    stats.topRisers.map((mover) => (
                      <Link
                        key={mover.id}
                        href={`/positions/${mover.id}`}
                        className="flex items-center gap-2 px-4 py-2.5 hover:bg-gray-50 transition-colors"
                      >
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-gray-900 truncate">
                            {mover.underlyingCompanyName}
                          </p>
                          <p className="text-xs text-gray-400 truncate">{mover.assetName}</p>
                        </div>
                        <span className="text-sm font-semibold text-rise tabular-nums">
                          {formatPercent(mover.changeRate ?? 0)}
                        </span>
                      </Link>
                    ))
                  )}
                </div>
              </div>
              {/* 하락 */}
              <div>
                <div className="px-4 py-2 text-xs font-semibold text-fall bg-blue-50/40 flex items-center gap-1">
                  <TrendingDown className="h-3 w-3" />
                  하락
                </div>
                <div className="divide-y divide-gray-50">
                  {stats.topFallers.length === 0 ? (
                    <p className="px-4 py-6 text-center text-xs text-gray-400">
                      하락 종목 없음
                    </p>
                  ) : (
                    stats.topFallers.map((mover) => (
                      <Link
                        key={mover.id}
                        href={`/positions/${mover.id}`}
                        className="flex items-center gap-2 px-4 py-2.5 hover:bg-gray-50 transition-colors"
                      >
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-gray-900 truncate">
                            {mover.underlyingCompanyName}
                          </p>
                          <p className="text-xs text-gray-400 truncate">{mover.assetName}</p>
                        </div>
                        <span className="text-sm font-semibold text-fall tabular-nums">
                          {formatPercent(mover.changeRate ?? 0)}
                        </span>
                      </Link>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}
        </Card>
      </div>

      {/* 기초자산 뉴스 (flat, 시간 desc) + 최근 공시 (flat, 시간 desc) */}
      {stats && stats.totalPositions > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Newspaper className="h-4 w-4 text-[#0A2A5E]" />
                기초자산 뉴스
              </CardTitle>
              {feedsLoading && <span className="text-xs text-gray-400">불러오는 중...</span>}
            </CardHeader>
            <div className="divide-y divide-gray-50 max-h-[420px] overflow-y-auto">
              {news.length === 0 && !feedsLoading ? (
                <div className="px-5 py-8 text-center text-sm text-gray-400">
                  최근 뉴스가 없습니다.
                </div>
              ) : (
                news.map((n, i) => (
                  <a
                    key={i}
                    href={n.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block px-5 py-3 hover:bg-gray-50 transition-colors"
                  >
                    <div className="flex items-center gap-2 mb-1">
                      <span className="text-xs font-medium text-[#0A2A5E]">
                        {n.companyName}
                      </span>
                      {n.source && (
                        <span className="text-xs text-gray-400">· {n.source}</span>
                      )}
                      <span className="text-xs text-gray-400 tabular-nums ml-auto">
                        {n.date}
                      </span>
                    </div>
                    <p className="text-sm text-gray-800 line-clamp-2">
                      {n.title}
                      <ExternalLink className="inline h-3 w-3 text-gray-300 ml-1" />
                    </p>
                  </a>
                ))
              )}
            </div>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <FileText className="h-4 w-4 text-[#0A2A5E]" />
                기초자산 최근 공시
              </CardTitle>
              {feedsLoading && <span className="text-xs text-gray-400">불러오는 중...</span>}
            </CardHeader>
            <div className="divide-y divide-gray-50 max-h-[420px] overflow-y-auto">
              {disclosures.length === 0 && !feedsLoading ? (
                <div className="px-5 py-8 text-center text-sm text-gray-400">
                  최근 공시가 없습니다.
                </div>
              ) : (
                disclosures.map((d, i) => (
                  <a
                    key={i}
                    href={d.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block px-5 py-3 hover:bg-gray-50 transition-colors"
                  >
                    <div className="flex items-center gap-2 mb-1">
                      <span className="text-xs font-medium text-[#0A2A5E]">
                        {d.companyName}
                      </span>
                      <span className="text-xs text-gray-400 tabular-nums ml-auto">
                        {d.date}
                      </span>
                    </div>
                    <p className="text-sm text-gray-800 line-clamp-2">
                      {d.title}
                      <ExternalLink className="inline h-3 w-3 text-gray-300 ml-1" />
                    </p>
                  </a>
                ))
              )}
            </div>
          </Card>
        </div>
      )}

      {/* 빈 상태 안내 */}
      {stats && stats.totalPositions === 0 && (
        <Card className="border-dashed border-2 border-gray-200">
          <CardContent className="text-center py-12">
            <Briefcase className="h-10 w-10 text-gray-300 mx-auto mb-3" />
            <h3 className="text-sm font-medium text-gray-900 mb-1">등록된 종목이 없습니다</h3>
            <p className="text-sm text-gray-500 mb-4">
              메자닌 종목을 등록하면 모니터링이 시작됩니다.
            </p>
            <Link
              href="/positions/new"
              className="inline-flex items-center px-4 py-2 bg-[#0A2A5E] text-white text-sm rounded-lg hover:bg-[#0d3a7a]"
            >
              첫 번째 종목 등록하기
            </Link>
          </CardContent>
        </Card>
      )}

      {/* 코벤펀드 보유종목 소식 — 명세부 기초자산의 공시·뉴스 (화면 맨 아래) */}
      {vfUnderlyings.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ChartPie className="h-4 w-4 text-[#0A2A5E]" />
              코벤펀드 보유종목 소식
            </CardTitle>
            <div className="flex items-center gap-2 text-xs text-gray-400">
              {vfLoading && <span>불러오는 중...</span>}
              <span>기초자산 {vfUnderlyings.length}종목</span>
              <Link href="/venture-funds/statements" className="text-[#0A2A5E] hover:underline">
                명세부
              </Link>
            </div>
          </CardHeader>

          <div className="grid grid-cols-1 lg:grid-cols-2 lg:divide-x divide-gray-100">
            <VfFeedList
              label="최근 공시"
              icon={<FileText className="h-3.5 w-3.5 text-gray-400" />}
              items={vfDisclosures}
              loading={vfLoading}
              fundsByTicker={vfFundsByTicker}
              empty="최근 공시가 없습니다."
            />
            <VfFeedList
              label="뉴스"
              icon={<Newspaper className="h-3.5 w-3.5 text-gray-400" />}
              items={vfNews}
              loading={vfLoading}
              fundsByTicker={vfFundsByTicker}
              empty="최근 뉴스가 없습니다."
            />
          </div>

          <div className="px-5 py-2.5 border-t border-gray-50 text-xs text-gray-400">
            {vfNoCorpCode > 0 ? (
              <>
                {vfNoCorpCode}종목은 아직 공시를 가져올 수 없습니다 (DART 기업고유번호 미확보).
                명세부 탭의 <b className="text-gray-500">기초자산 찾기</b>를 한 번 눌러 주세요.
              </>
            ) : (
              <>
                평가금액이 큰 기초자산부터 가져옵니다. 종목코드를 찾지 못한 보유종목은 빠집니다 —
                명세부 탭의 &ldquo;기초자산 찾기&rdquo;로 채울 수 있습니다.
              </>
            )}
          </div>
        </Card>
      )}
    </div>
  );
}

/** 코벤펀드 기초자산의 공시·뉴스 한 열. 어느 펀드가 담고 있는지 같이 보여 준다. */
function VfFeedList({
  label,
  icon,
  items,
  loading,
  fundsByTicker,
  empty,
}: {
  label: string;
  icon: React.ReactNode;
  items: FeedItem[];
  loading: boolean;
  fundsByTicker: Map<string, string[]>;
  empty: string;
}) {
  return (
    <div>
      <div className="px-5 pt-3 pb-1.5 flex items-center gap-1.5 text-xs font-semibold text-gray-500">
        {icon}
        {label}
        {items.length > 0 && <span className="font-normal text-gray-400">{items.length}</span>}
      </div>
      <div className="divide-y divide-gray-50 max-h-[360px] overflow-y-auto">
        {items.length === 0 ? (
          <div className="px-5 py-8 text-center text-sm text-gray-400">
            {loading ? "불러오는 중..." : empty}
          </div>
        ) : (
          items.map((it, i) => {
            const funds = fundsByTicker.get(it.ticker) ?? [];
            return (
              <a
                key={`${it.url}-${i}`}
                href={it.url}
                target="_blank"
                rel="noopener noreferrer"
                className="block px-5 py-3 hover:bg-gray-50 transition-colors"
              >
                <div className="flex items-center gap-2 mb-1">
                  <span className="text-xs font-medium text-[#0A2A5E]">{it.companyName}</span>
                  {funds.length > 0 && (
                    <span
                      className="text-xs text-gray-400 truncate max-w-[200px]"
                      title={funds.join(", ")}
                    >
                      · {funds.length === 1 ? funds[0] : `${funds[0]} 외 ${funds.length - 1}`}
                    </span>
                  )}
                  <span className="text-xs text-gray-400 tabular-nums ml-auto flex-shrink-0">
                    {it.date}
                  </span>
                </div>
                <p className="text-sm text-gray-800 line-clamp-2">
                  {it.title}
                  <ExternalLink className="inline h-3 w-3 text-gray-300 ml-1" />
                </p>
              </a>
            );
          })
        )}
      </div>
    </div>
  );
}
