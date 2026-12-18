"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import {
  Plus,
  TrendingUp,
  TrendingDown,
  Search,
  Trash2,
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
  Filter,
} from "lucide-react";
import {
  formatKRW,
  formatKRWShort,
  formatPercent,
  formatDate,
  formatDateTime,
  INVESTMENT_TYPE_LABEL,
  RISK_CHECK_LABELS,
  isStockCode,
  startOfTodayKST,
} from "@/lib/utils";
import type { RiskSummary } from "@/lib/positionsQuery";

interface Position {
  id: string;
  bondCode: string | null;
  assetName: string;
  underlyingTicker: string;
  underlyingCompanyName: string;
  underlyingMarket: string;
  mezzanineType: string;
  investmentType: string;
  investmentAmount: string | null;
  exitedAmount: string | null;
  issueDate: string | null;
  maturityDate: string | null;
  currentConversionPrice: number | null;
  putOptionStartDate: string | null;
  putOptionEndDate: string | null;
  putOptionSchedule: string | null;
  isActive: boolean;
  risk?: RiskSummary | null;
}

/** 이보다 오래된 체크리스트 결과는 흐리게 — 상세를 열거나 "리스크 점검" 으로 다시 점검한다 */
const RISK_STALE_MS = 7 * 86_400_000;

/**
 * "리스크 점검" 버튼이 한 번에 돌리는 종목 수. 점검 하나가 DART·네이버를 여러 번 부르고
 * 1~3초 걸린다. 서버 한 번에 다 돌리면 함수 제한시간(60초)을 넘기므로 브라우저에서
 * 종목별 API(POST /api/positions/[id]/risk-check)를 몇 개씩 나눠 부른다.
 */
const RISK_CONCURRENCY = 3;

/** RISK 셀 표기·툴팁·정렬값. 점검한 적 없으면 null. */
function riskCell(risk: RiskSummary | null | undefined, now: number) {
  if (!risk) return null;
  const names = (ids: string[]) => ids.map((id) => RISK_CHECK_LABELS[id]?.name ?? id).join(", ");
  const stale = now - new Date(risk.checkedAt).getTime() > RISK_STALE_MS;
  const title = [
    `마지막 점검 ${formatDateTime(risk.checkedAt)}${stale ? " (7일 넘게 지남 — 상세를 열거나 리스크 점검을 누르면 다시 점검합니다)" : ""}`,
    risk.critical.length ? `위험: ${names(risk.critical)}` : null,
    risk.warning.length ? `주의: ${names(risk.warning)}` : null,
  ]
    .filter(Boolean)
    .join("\n");
  return { critical: risk.critical.length, warning: risk.warning.length, stale, title };
}

/**
 * 조기상환청구권 다음 행사가능 회차 표기.
 * 오늘 날짜가 회차 [from, to] 범위 안에 있으면 exercisable=true → 셀 색상을 빨간색으로.
 * 기간은 표에서 두 줄("시작" / "~ 끝")로 보여 준다 — 열 폭을 줄이려고.
 */
function nextPutWindow(
  scheduleJson: string | null,
  startIso: string | null,
  endIso: string | null,
): { text: string; end?: string; exercisable: boolean } {
  const today = startOfTodayKST();
  const fmt = (iso: string) => iso.slice(0, 10);

  if (scheduleJson) {
    try {
      const rows = JSON.parse(scheduleJson) as Array<{ from: string; to: string }>;
      if (Array.isArray(rows) && rows.length > 0) {
        for (const row of rows) {
          const from = new Date(row.from);
          const to = new Date(row.to);
          if (today > to) continue;
          const exercisable = today >= from && today <= to;
          return { text: fmt(row.from), end: fmt(row.to), exercisable };
        }
        return { text: "종료", exercisable: false };
      }
    } catch {
      // fall through
    }
  }
  if (!startIso || !endIso) return { text: "-", exercisable: false };
  const start = new Date(startIso);
  const end = new Date(endIso);
  if (today < start) return { text: fmt(startIso), end: fmt(endIso), exercisable: false };
  if (today <= end) return { text: "현재", end: fmt(endIso), exercisable: true };
  return { text: "종료", exercisable: false };
}

interface LiveQuote {
  price: number;
  changeRate: number;
  /** 이 시세를 받아온 시각 (ms epoch). 부분 실패로 갱신이 밀린 값을 흐리게 표시하는 데 사용. */
  at: number;
}

/** 이 시세가 마지막 갱신 이후 얼마나 지났는지 (분). 2주기(=2분) 넘으면 stale 로 본다. */
const STALE_AFTER_MS = 2 * 60_000;

type SortDir = "asc" | "desc";
type ColKind = "text" | "enum" | "number" | "date";

interface ColumnDef {
  key: string;
  label: string;
  kind: ColKind;
  align?: "left" | "center" | "right";
  enumOptions?: Array<{ value: string; label: string }>;
  /** 이 컬럼의 filter 값을 갖고 있는 position이 통과하는지 (텍스트) */
}

const COLUMNS: ColumnDef[] = [
  { key: "assetName", label: "종목명", kind: "text", align: "left" },
  { key: "underlyingCompanyName", label: "기초자산", kind: "text", align: "left" },
  {
    key: "mezzanineType",
    label: "형태",
    kind: "enum",
    align: "center",
    enumOptions: [
      { value: "CB", label: "CB" },
      { value: "BW", label: "BW" },
      { value: "EB", label: "EB" },
      { value: "RCPS", label: "RCPS" },
      { value: "COMMON", label: "보통주" },
    ],
  },
  {
    key: "investmentType",
    label: "투자구분",
    kind: "enum",
    align: "center",
    enumOptions: [
      { value: "DIRECT", label: INVESTMENT_TYPE_LABEL.DIRECT ?? "직접" },
      { value: "INDIRECT", label: INVESTMENT_TYPE_LABEL.INDIRECT ?? "간접" },
    ],
  },
  { key: "investmentAmount", label: "투자금액", kind: "number", align: "right" },
  { key: "currentPrice", label: "현재가", kind: "number", align: "right" },
  { key: "changeRate", label: "등락률", kind: "number", align: "right" },
  { key: "currentConversionPrice", label: "전환/교환가액", kind: "number", align: "right" },
  { key: "parity", label: "패리티", kind: "number", align: "right" },
  { key: "issueDate", label: "발행일", kind: "date", align: "center" },
  { key: "nextPut", label: "다음 Put", kind: "date", align: "center" },
  { key: "maturityDate", label: "만기일", kind: "date", align: "center" },
  { key: "risk", label: "RISK", kind: "number", align: "center" },
];

interface DerivedRow extends Position {
  __currentPrice: number | null;
  __changeRate: number | null;
  __parity: number | null;
  __nextPutStart: number | null; // ms epoch, 정렬용
}

/** 잔여 원금 = 투자금액 − 부분 Exit 원금 합계. 투자금액이 없으면 null. */
function remainingAmount(p: Pick<Position, "investmentAmount" | "exitedAmount">): number | null {
  if (!p.investmentAmount) return null;
  return Number(p.investmentAmount) - Number(p.exitedAmount ?? 0);
}

/** 정렬 시 null/undefined는 항상 끝으로 밀리게. */
function compareValues(a: unknown, b: unknown, dir: SortDir): number {
  const aNull = a === null || a === undefined || (typeof a === "number" && Number.isNaN(a));
  const bNull = b === null || b === undefined || (typeof b === "number" && Number.isNaN(b));
  if (aNull && bNull) return 0;
  if (aNull) return 1; // null → 끝
  if (bNull) return -1;
  let cmp: number;
  if (typeof a === "number" && typeof b === "number") cmp = a - b;
  else cmp = String(a).localeCompare(String(b), "ko");
  return dir === "asc" ? cmp : -cmp;
}

/**
 * 보유종목 표. 초기 데이터는 서버 컴포넌트(page.tsx)가 DB 에서 직접 읽어
 * props 로 내려주므로, 첫 화면에 이미 목록이 채워져 있다.
 * 클라이언트는 이후 시세 갱신과 정렬·필터 상호작용만 담당한다.
 */
export default function PositionsClient({
  initialPositions,
  initialSearch = "",
}: {
  initialPositions: Position[];
  initialSearch?: string;
}) {
  const router = useRouter();
  const [positions, setPositions] = useState<Position[]>(initialPositions);
  // 서버가 이미 목록을 채워줬으므로 첫 렌더에서 스피너를 띄우지 않는다.
  const [loading, setLoading] = useState(initialPositions.length === 0);
  const [search, setSearch] = useState(initialSearch);
  // 이미 목록 화면에 있는 상태에서 헤더로 다시 검색하면 같은 컴포넌트가 새 props 만
  // 받는다 — 검색칸을 그 값으로 맞춘다.
  useEffect(() => setSearch(initialSearch), [initialSearch]);
  const [livePrices, setLivePrices] = useState<Record<string, LiveQuote>>({});
  const [refreshing, setRefreshing] = useState(false);
  const [priceError, setPriceError] = useState<string | null>(null);
  // 리스크 일괄 점검: 진행 상황, 지금 점검 중인 종목, 실패 사유
  const [riskProgress, setRiskProgress] = useState<{ done: number; total: number } | null>(null);
  const [riskBusy, setRiskBusy] = useState<Set<string>>(new Set());
  const [riskErrors, setRiskErrors] = useState<Record<string, string>>({});
  const riskAbort = useRef<AbortController | null>(null);
  useEffect(() => () => riskAbort.current?.abort(), []);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [sortCol, setSortCol] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  // filters: text → 문자열, enum → 선택된 값 배열 (빈배열이면 미필터)
  const [filters, setFilters] = useState<Record<string, string | string[]>>({});
  const [openFilter, setOpenFilter] = useState<string | null>(null);
  const headerRef = useRef<HTMLTableSectionElement>(null);

  // 필터 팝오버 외부 클릭 시 닫기
  useEffect(() => {
    if (!openFilter) return;
    function onDown(e: MouseEvent) {
      if (!headerRef.current) return;
      if (!headerRef.current.contains(e.target as Node)) setOpenFilter(null);
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [openFilter]);

  function toggleSort(col: string) {
    if (sortCol !== col) {
      setSortCol(col);
      setSortDir("asc");
    } else if (sortDir === "asc") {
      setSortDir("desc");
    } else {
      setSortCol(null);
    }
  }

  function clearFilter(col: string) {
    setFilters((prev) => {
      const next = { ...prev };
      delete next[col];
      return next;
    });
  }

  const [reparsingAll, setReparsingAll] = useState(false);
  async function reparseAllPositions() {
    if (
      !confirm(
        "모든 활성 종목의 저장된 DART 원문을 다시 파싱해 풋/콜 옵션 필드를 갱신합니다. 종목 수에 따라 수십 초 걸릴 수 있음. 계속?",
      )
    )
      return;
    setReparsingAll(true);
    try {
      const res = await fetch("/api/positions/reparse-all", { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        alert(`전체 재파싱 실패: ${data.error ?? res.status}`);
        return;
      }
      const failed = (data.results ?? [])
        .filter((r: { ok: boolean }) => !r.ok)
        .map((r: { assetName: string; error: string }) => `${r.assetName}: ${r.error}`)
        .slice(0, 8)
        .join("\n");
      alert(
        `전체 재파싱 완료 — 성공 ${data.ok}/${data.total}${
          data.failed ? `, 실패 ${data.failed}` : ""
        }${failed ? `\n\n실패 종목:\n${failed}` : ""}`,
      );
      sessionStorage.removeItem("positionsList");
      window.location.reload();
    } catch (e) {
      alert(e instanceof Error ? e.message : "네트워크 오류");
    } finally {
      setReparsingAll(false);
    }
  }

  async function refreshLivePricesByTickers(tickers: string[]) {
    const uniq = Array.from(new Set(tickers.filter((t) => /^\d{6}$/.test(t))));
    if (uniq.length === 0) return;
    setRefreshing(true);
    setPriceError(null);
    try {
      // save=false: DB 스냅샷 스킵 → 응답 시간 반토막
      // t=Date.now(): 브라우저/CDN 캐시 무시하고 매 호출마다 fresh 응답
      const res = await fetch(`/api/prices?tickers=${uniq.join(",")}&save=false&t=${Date.now()}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        setPriceError(data.error || `시세 조회 실패 (HTTP ${res.status})`);
        return;
      }
      const quotes = (data as {
        quotes: Record<string, { price?: number; changeRate?: number; error?: string }>;
      }).quotes;
      const fetched: Record<string, LiveQuote> = {};
      const failed: string[] = [];
      const now = Date.now();
      for (const [t, q] of Object.entries(quotes)) {
        if (typeof q.price === "number") {
          fetched[t] = { price: q.price, changeRate: q.changeRate ?? 0, at: now };
        } else if (q.error) {
          failed.push(`${t}: ${q.error}`);
        }
      }
      // 부분 실패 시 직전 값을 지우지 않고 병합 — 13종목 중 2개만 실패해도
      // 그 2행이 "-" 로 떨어져 화면이 깜빡이던 문제. 실패한 티커는 이전 시세를
      // 그대로 유지하고, 오래된 값은 셀에서 회색 처리해 구분한다.
      setLivePrices((prev) => ({ ...prev, ...fetched }));
      if (failed.length === 0) {
        setPriceError(null);
      } else if (Object.keys(fetched).length === 0) {
        setPriceError(failed.slice(0, 3).join(" / "));
      } else {
        // 부분 실패도 조용히 넘기지 않고 건수를 표시
        setPriceError(
          `${Object.keys(quotes).length}종목 중 ${failed.length}건 조회 실패 (${failed[0]})`,
        );
      }
    } catch (err) {
      setPriceError(err instanceof Error ? err.message : "네트워크 오류");
    } finally {
      setRefreshing(false);
    }
  }

  /** 모든 종목의 리스크 체크리스트를 다시 점검한다 (재무는 새 공시가 있을 때만 다시 받는다). */
  async function refreshAllRisk() {
    const targets = positions.filter((p) => isStockCode(p.underlyingTicker));
    if (targets.length === 0) return;
    const ctrl = new AbortController();
    riskAbort.current = ctrl;
    setRiskErrors({});
    setRiskProgress({ done: 0, total: targets.length });
    let next = 0;
    let done = 0;
    const work = async () => {
      while (next < targets.length && !ctrl.signal.aborted) {
        const p = targets[next++];
        setRiskBusy((s) => new Set(s).add(p.id));
        try {
          const res = await fetch(`/api/positions/${p.id}/risk-check`, {
            method: "POST",
            cache: "no-store",
            signal: ctrl.signal,
          });
          const body = (await res.json().catch(() => null)) as {
            results?: Array<{ checkId: string; status: string; checkedAt: string }>;
            error?: string;
          } | null;
          if (!res.ok || !body?.results) throw new Error(body?.error ?? `HTTP ${res.status}`);
          const ids = (st: string) => body.results!.filter((r) => r.status === st).map((r) => r.checkId).sort();
          const risk: RiskSummary = {
            critical: ids("CRITICAL"),
            warning: ids("WARNING"),
            checkedAt: body.results[0]?.checkedAt ?? new Date().toISOString(),
          };
          setPositions((prev) => prev.map((x) => (x.id === p.id ? { ...x, risk } : x)));
        } catch (e) {
          if (ctrl.signal.aborted) return;
          const msg = e instanceof Error ? e.message : String(e);
          setRiskErrors((m) => ({ ...m, [p.id]: msg }));
        } finally {
          setRiskBusy((s) => {
            const n = new Set(s);
            n.delete(p.id);
            return n;
          });
          done++;
          if (!ctrl.signal.aborted) setRiskProgress({ done, total: targets.length });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(RISK_CONCURRENCY, targets.length) }, work));
    if (ctrl.signal.aborted) return;
    setRiskProgress(null);
    riskAbort.current = null;
    // 상세·대시보드에 남은 라우터 캐시를 비운다 (목록 숫자는 위에서 이미 바꿨다)
    router.refresh();
  }

  async function deletePosition(id: string, assetName: string) {
    if (!confirm(`"${assetName}" 종목을 삭제하시겠습니까?\n관련 스냅샷·공시·뉴스·알림·이력 데이터도 모두 함께 영구 삭제됩니다.`)) {
      return;
    }
    setDeletingId(id);
    try {
      const res = await fetch(`/api/positions/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        alert(data.error || `삭제 실패 (HTTP ${res.status})`);
        return;
      }
      setPositions((prev) => prev.filter((p) => p.id !== id));
      // 화면은 위에서 바로 지웠다. refresh 는 30초 라우터 캐시에 남은 옛 목록
      // (삭제한 행 포함)을 버리게 하려는 것 — 다른 메뉴에 갔다 돌아와도 안 보이게.
      router.refresh();
    } catch (err) {
      alert(err instanceof Error ? err.message : "네트워크 오류");
    } finally {
      setDeletingId(null);
    }
  }

  useEffect(() => {
    // 서버가 목록을 이미 내려줬으므로 sessionStorage hydrate 도, 목록 재조회도
    // 필요 없다. 시세만 바로 붙이면 된다.
    if (initialPositions.length > 0) {
      refreshLivePricesByTickers(initialPositions.map((p) => p.underlyingTicker));
      try {
        sessionStorage.setItem("positionsList", JSON.stringify(initialPositions));
      } catch {
        // storage full 등 무시
      }
      return;
    }

    // 서버 데이터가 비어있는 경우 (첫 등록 직후 등) 만 클라이언트에서 한 번 조회
    fetch("/api/positions", { cache: "no-store" })
      .then((r) => r.json())
      .then((data) => {
        const list = Array.isArray(data) ? data : [];
        setPositions(list);
        setLoading(false);
        try {
          sessionStorage.setItem("positionsList", JSON.stringify(list));
        } catch {
          // storage full 등 무시
        }
        const tickers = list.map((p: Position) => p.underlyingTicker);
        if (tickers.length > 0) {
          refreshLivePricesByTickers(tickers);
        }
      });
    // initialPositions 는 서버 렌더마다 새 배열이지만 마운트 시 1회만 돌면 된다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (positions.length === 0) return;
    const id = setInterval(
      () => refreshLivePricesByTickers(positions.map((p) => p.underlyingTicker)),
      60_000,
    );
    return () => clearInterval(id);
  }, [positions]);

  // 각 행에 정렬용 파생값 붙임
  const derived: DerivedRow[] = useMemo(() => {
    return positions.map((p) => {
      const live = livePrices[p.underlyingTicker];
      const price = live?.price ?? null;
      const changeRate = live?.changeRate ?? null;
      const parity =
        price !== null && p.currentConversionPrice
          ? (price / p.currentConversionPrice) * 100
          : null;
      let nextPutStart: number | null = null;
      if (p.putOptionSchedule) {
        try {
          const rows = JSON.parse(p.putOptionSchedule) as Array<{ from: string; to: string }>;
          const today = startOfTodayKST();
          for (const r of rows) {
            if (today > new Date(r.to)) continue;
            nextPutStart = new Date(r.from).getTime();
            break;
          }
        } catch {
          // ignore
        }
      }
      if (nextPutStart === null && p.putOptionStartDate) {
        nextPutStart = new Date(p.putOptionStartDate).getTime();
      }
      return {
        ...p,
        __currentPrice: price,
        __changeRate: changeRate,
        __parity: parity,
        __nextPutStart: nextPutStart,
      };
    });
  }, [positions, livePrices]);

  // 필터 적용
  const filtered = useMemo(() => {
    const q = search.toLowerCase();
    return derived.filter((p) => {
      // 상단 검색어
      if (q) {
        const hit =
          p.assetName.toLowerCase().includes(q) ||
          p.underlyingCompanyName.toLowerCase().includes(q) ||
          p.underlyingTicker.includes(search);
        if (!hit) return false;
      }
      // 컬럼 필터
      for (const [col, f] of Object.entries(filters)) {
        if (typeof f === "string" && f.trim()) {
          const term = f.toLowerCase();
          let target = "";
          if (col === "assetName") target = p.assetName.toLowerCase();
          else if (col === "underlyingCompanyName")
            target = `${p.underlyingCompanyName} ${p.underlyingTicker}`.toLowerCase();
          if (!target.includes(term)) return false;
        } else if (Array.isArray(f) && f.length > 0) {
          const val = (p as unknown as Record<string, string>)[col];
          if (!f.includes(val)) return false;
        }
      }
      return true;
    });
  }, [derived, filters, search]);

  // 정렬 적용
  const sorted = useMemo(() => {
    if (!sortCol) return filtered;
    const getValue = (p: DerivedRow): unknown => {
      switch (sortCol) {
        case "assetName":
          return p.assetName;
        case "underlyingCompanyName":
          return p.underlyingCompanyName;
        case "mezzanineType":
          return p.mezzanineType;
        case "investmentType":
          return p.investmentType;
        case "investmentAmount":
          return remainingAmount(p);
        case "currentPrice":
          return p.__currentPrice;
        case "changeRate":
          return p.__changeRate;
        case "currentConversionPrice":
          return p.currentConversionPrice;
        case "parity":
          return p.__parity;
        case "issueDate":
          return p.issueDate ? new Date(p.issueDate).getTime() : null;
        case "nextPut":
          return p.__nextPutStart;
        case "maturityDate":
          return p.maturityDate ? new Date(p.maturityDate).getTime() : null;
        case "risk":
          // 위험 개수 우선, 같으면 주의 개수. 미점검은 끝으로
          return p.risk ? p.risk.critical.length * 100 + p.risk.warning.length : null;
        default:
          return null;
      }
    };
    return [...filtered].sort((a, b) => compareValues(getValue(a), getValue(b), sortDir));
  }, [filtered, sortCol, sortDir]);

  const now = Date.now();

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold text-gray-900">보유 종목</h1>
        <div className="flex items-center gap-2">
          {priceError && (
            <span
              className="text-xs text-red-500 max-w-md truncate"
              title={priceError}
            >
              {/* 부분 실패는 건수를 그대로 보여준다 — 조용히 "-" 만 남아
                  원인을 알 수 없던 문제. 전체 실패만 통칭 메시지. */}
              {priceError.includes("조회 실패") ? priceError : "시세 조회 실패"}
            </span>
          )}
          {!riskProgress && Object.keys(riskErrors).length > 0 && (
            <span
              className="text-xs text-red-500 max-w-xs truncate"
              title={Object.entries(riskErrors)
                .map(([id, msg]) => `${positions.find((p) => p.id === id)?.assetName ?? id}: ${msg}`)
                .join("\n")}
            >
              리스크 점검 {Object.keys(riskErrors).length}건 실패
            </span>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={reparseAllPositions}
            disabled={reparsingAll || positions.length === 0}
            title="모든 종목 저장된 DART 원문 재파싱 (풋/콜 옵션 필드만)"
          >
            {reparsingAll ? "재파싱 중..." : "전체 재파싱"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => refreshLivePricesByTickers(positions.map((p) => p.underlyingTicker))}
            disabled={refreshing || positions.length === 0}
            title="실시간 시세 새로고침"
          >
            {refreshing ? "새로고침 중..." : "시세 새로고침"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={refreshAllRisk}
            disabled={riskProgress !== null || positions.length === 0}
            title="모든 종목의 리스크 체크리스트(관리종목 요건)를 다시 점검 — 재무는 새 공시가 있을 때만 다시 받습니다"
          >
            {riskProgress ? `리스크 점검 중 ${riskProgress.done}/${riskProgress.total}` : "리스크 점검"}
          </Button>
          <Link href="/positions/new">
            <Button variant="primary" size="sm">
              <Plus className="h-4 w-4" />
              종목 등록
            </Button>
          </Link>
        </div>
      </div>

      {/* 검색 */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
        <input
          type="text"
          placeholder="종목명, 회사명, 종목코드 검색..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full pl-9 pr-4 py-2.5 text-sm border border-gray-200 rounded-xl bg-white focus:outline-none focus:border-[#0A2A5E] focus:ring-1 focus:ring-[#0A2A5E]"
        />
      </div>

      {loading ? (
        <div className="text-center py-12 text-sm text-gray-400">불러오는 중...</div>
      ) : sorted.length === 0 ? (
        <Card className="border-dashed border-2 border-gray-200">
          <div className="text-center py-12">
            <p className="text-gray-500 mb-4">
              {search || Object.keys(filters).length > 0
                ? "검색/필터 결과가 없습니다."
                : "등록된 종목이 없습니다."}
            </p>
            {!search && Object.keys(filters).length === 0 && (
              <Link href="/positions/new">
                <Button variant="primary">
                  <Plus className="h-4 w-4" />
                  첫 번째 종목 등록하기
                </Button>
              </Link>
            )}
          </div>
        </Card>
      ) : (
        <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead ref={headerRef}>
                <tr className="border-b border-gray-100 bg-gray-50">
                  {COLUMNS.map((col) => {
                    const filterActive =
                      (typeof filters[col.key] === "string" &&
                        (filters[col.key] as string).trim().length > 0) ||
                      (Array.isArray(filters[col.key]) &&
                        (filters[col.key] as string[]).length > 0);
                    const isSorted = sortCol === col.key;
                    const alignClass =
                      col.align === "right"
                        ? "justify-end"
                        : col.align === "center"
                          ? "justify-center"
                          : "justify-start";
                    const canFilter = col.kind === "text" || col.kind === "enum";
                    return (
                      <th
                        key={col.key}
                        className="px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide relative whitespace-nowrap"
                      >
                        <div className={`flex items-center gap-1 ${alignClass}`}>
                          <button
                            type="button"
                            onClick={() => toggleSort(col.key)}
                            className="flex items-center gap-1 hover:text-[#0A2A5E]"
                            title="클릭하여 정렬"
                          >
                            <span>{col.label}</span>
                            {isSorted ? (
                              sortDir === "asc" ? (
                                <ArrowUp className="h-3 w-3 text-[#0A2A5E]" />
                              ) : (
                                <ArrowDown className="h-3 w-3 text-[#0A2A5E]" />
                              )
                            ) : (
                              <ArrowUpDown className="h-3 w-3 text-gray-300" />
                            )}
                          </button>
                          {canFilter && (
                            <button
                              type="button"
                              onClick={() =>
                                setOpenFilter(openFilter === col.key ? null : col.key)
                              }
                              className={`p-0.5 rounded hover:bg-gray-200 ${
                                filterActive ? "text-[#0A2A5E]" : "text-gray-300"
                              }`}
                              title="필터"
                            >
                              <Filter className="h-3 w-3" />
                            </button>
                          )}
                        </div>

                        {openFilter === col.key && canFilter && (
                          <div className="absolute top-full mt-1 left-0 z-40 min-w-[180px] bg-white border border-gray-200 rounded-lg shadow-lg p-3 normal-case font-normal">
                            {col.kind === "text" ? (
                              <div className="space-y-2">
                                <input
                                  type="text"
                                  autoFocus
                                  value={(filters[col.key] as string) ?? ""}
                                  onChange={(e) =>
                                    setFilters((prev) => ({
                                      ...prev,
                                      [col.key]: e.target.value,
                                    }))
                                  }
                                  placeholder="포함할 텍스트..."
                                  className="w-full px-2 py-1.5 text-xs border border-gray-200 rounded focus:outline-none focus:border-[#0A2A5E]"
                                />
                                <div className="flex justify-between gap-2">
                                  <button
                                    type="button"
                                    onClick={() => clearFilter(col.key)}
                                    className="text-xs text-gray-500 hover:text-gray-700"
                                  >
                                    필터 해제
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setOpenFilter(null)}
                                    className="text-xs text-[#0A2A5E] font-medium"
                                  >
                                    닫기
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <div className="space-y-1.5">
                                {col.enumOptions!.map((opt) => {
                                  const arr = (filters[col.key] as string[]) ?? [];
                                  const checked = arr.includes(opt.value);
                                  return (
                                    <label
                                      key={opt.value}
                                      className="flex items-center gap-2 text-xs cursor-pointer hover:bg-gray-50 px-1 py-0.5 rounded"
                                    >
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        onChange={(e) => {
                                          setFilters((prev) => {
                                            const cur = (prev[col.key] as string[]) ?? [];
                                            const next = e.target.checked
                                              ? [...cur, opt.value]
                                              : cur.filter((v) => v !== opt.value);
                                            const clone = { ...prev };
                                            if (next.length === 0) delete clone[col.key];
                                            else clone[col.key] = next;
                                            return clone;
                                          });
                                        }}
                                        className="rounded accent-[#0A2A5E]"
                                      />
                                      <span>{opt.label}</span>
                                    </label>
                                  );
                                })}
                                <div className="flex justify-between gap-2 pt-2 border-t border-gray-100">
                                  <button
                                    type="button"
                                    onClick={() => clearFilter(col.key)}
                                    className="text-xs text-gray-500 hover:text-gray-700"
                                  >
                                    필터 해제
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setOpenFilter(null)}
                                    className="text-xs text-[#0A2A5E] font-medium"
                                  >
                                    닫기
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </th>
                    );
                  })}
                  <th className="px-2 py-3"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {sorted.map((pos) => {
                  const live = livePrices[pos.underlyingTicker];
                  const price = live?.price;
                  const changeRate = live?.changeRate ?? 0;
                  // 이번 갱신에서 실패해 직전 값이 유지된 경우 — 흐리게 표시
                  const isStale = live ? Date.now() - live.at > STALE_AFTER_MS : false;
                  const isRise = changeRate > 0;
                  const isFall = changeRate < 0;
                  const parity =
                    price && pos.currentConversionPrice
                      ? (price / pos.currentConversionPrice) * 100
                      : null;

                  return (
                    <tr
                      key={pos.id}
                      className="hover:bg-blue-50/30 transition-colors cursor-pointer"
                      // 예전엔 window.location.href 로 문서를 통째로 다시 받았다 (JS 재실행·
                      // 셸 재렌더·하이드레이션 전부 다시). 클라이언트 라우팅으로 본문만 교체한다.
                      //
                      // 마우스를 올리면 상세 페이지를 데이터까지 미리 받아 둔다 (Next 14 의
                      // router.prefetch 기본값은 FULL). 올려놓고 누르기까지의 짧은 틈에 서버
                      // 왕복이 끝나서 클릭하면 바로 뜬다. 이렇게 받은 페이지는 최대 5분
                      // 재사용되지만 수정·삭제 경로는 router.refresh() 로 캐시를 비우고,
                      // 현재가는 상세 화면이 마운트될 때 따로 새로 받는다.
                      onClick={() => router.push(`/positions/${pos.id}`)}
                      onMouseEnter={() => router.prefetch(`/positions/${pos.id}`)}
                    >
                      <td className="px-4 py-3">
                        <div>
                          <p className="font-medium text-gray-900">{pos.assetName}</p>
                          {pos.bondCode && (
                            <p className="text-xs text-gray-400">{pos.bondCode}</p>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div>
                          <p className="font-medium text-gray-900">{pos.underlyingCompanyName}</p>
                          <p className="text-xs text-gray-400">
                            {pos.underlyingTicker} · {pos.underlyingMarket}
                          </p>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-center">
                        <Badge variant="neutral">{pos.mezzanineType}</Badge>
                      </td>
                      <td className="px-4 py-3 text-center">
                        <span className="text-xs text-gray-600">
                          {INVESTMENT_TYPE_LABEL[pos.investmentType] || pos.investmentType}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-sm text-gray-900">
                        {pos.investmentAmount ? (
                          <>
                            {formatKRW(remainingAmount(pos))}
                            {pos.exitedAmount && (
                              <p
                                className="text-xs text-gray-400"
                                title={`투자원금 ${formatKRW(Number(pos.investmentAmount))} 중 Exit ${formatKRW(Number(pos.exitedAmount))}`}
                              >
                                Exit {formatKRWShort(Number(pos.exitedAmount))}
                              </p>
                            )}
                          </>
                        ) : (
                          "-"
                        )}
                      </td>
                      <td
                        className={`px-4 py-3 text-right tabular-nums text-sm font-medium ${
                          isStale ? "text-gray-400" : "text-gray-900"
                        }`}
                        title={
                          isStale
                            ? `${new Date(live!.at).toLocaleTimeString("ko-KR")} 기준 (갱신 실패로 직전 값 유지)`
                            : undefined
                        }
                      >
                        {price ? formatKRW(price) : "-"}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {price !== undefined ? (
                          <span
                            className={`tabular-nums text-sm font-semibold flex items-center justify-end gap-0.5 ${
                              isRise ? "text-rise" : isFall ? "text-fall" : "text-gray-500"
                            }`}
                          >
                            {isRise ? (
                              <TrendingUp className="h-3 w-3" />
                            ) : isFall ? (
                              <TrendingDown className="h-3 w-3" />
                            ) : null}
                            {formatPercent(changeRate)}
                          </span>
                        ) : (
                          <span className="text-gray-400 text-sm">-</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-sm text-gray-900">
                        {pos.currentConversionPrice ? formatKRW(pos.currentConversionPrice) : "-"}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-sm">
                        {parity !== null ? (
                          <span
                            className={`font-medium ${
                              parity >= 100 ? "text-green-600" : parity >= 80 ? "text-yellow-600" : "text-red-600"
                            }`}
                          >
                            {parity.toFixed(0)}%
                          </span>
                        ) : (
                          "-"
                        )}
                      </td>
                      <td className="px-4 py-3 text-center text-sm text-gray-600">
                        {formatDate(pos.issueDate)}
                      </td>
                      {(() => {
                        const put = nextPutWindow(
                          pos.putOptionSchedule,
                          pos.putOptionStartDate,
                          pos.putOptionEndDate,
                        );
                        return (
                          <td
                            className={`px-4 py-3 text-center tabular-nums text-xs whitespace-nowrap ${
                              put.exercisable
                                ? "text-red-600 font-semibold"
                                : "text-gray-600"
                            }`}
                          >
                            {put.text}
                            {put.end && <span className="block">~ {put.end}</span>}
                          </td>
                        );
                      })()}
                      <td className="px-4 py-3 text-center text-sm text-gray-600">
                        {formatDate(pos.maturityDate)}
                      </td>
                      {(() => {
                        if (riskBusy.has(pos.id))
                          return (
                            <td className="px-4 py-3 text-center text-xs text-gray-400 whitespace-nowrap animate-pulse">
                              점검 중…
                            </td>
                          );
                        const failed = riskErrors[pos.id];
                        const r = riskCell(pos.risk, now);
                        if (failed && !r)
                          return (
                            <td
                              className="px-4 py-3 text-center text-xs text-red-400 whitespace-nowrap"
                              title={`점검 실패: ${failed}`}
                            >
                              실패
                            </td>
                          );
                        if (!r)
                          return (
                            <td
                              className="px-4 py-3 text-center text-xs text-gray-300 whitespace-nowrap"
                              title="아직 점검하지 않았습니다 — 상세를 열거나 리스크 점검을 누르면 점검합니다"
                            >
                              미점검
                            </td>
                          );
                        return (
                          <td
                            className={`px-4 py-3 text-center text-xs tabular-nums whitespace-nowrap ${
                              r.stale ? "opacity-40" : ""
                            }`}
                            title={failed ? `${r.title}\n이번 점검 실패: ${failed}` : r.title}
                          >
                            <span className={r.critical ? "text-red-600 font-semibold" : "text-gray-400"}>
                              위험 {r.critical}
                            </span>
                            <span className="text-gray-300"> / </span>
                            <span className={r.warning ? "text-yellow-700 font-semibold" : "text-gray-400"}>
                              주의 {r.warning}
                            </span>
                          </td>
                        );
                      })()}
                      <td className="px-2 py-3 text-center">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            deletePosition(pos.id, pos.assetName);
                          }}
                          disabled={deletingId === pos.id}
                          className="p-1.5 rounded-lg text-gray-400 hover:text-red-600 hover:bg-red-50 disabled:opacity-30 disabled:cursor-not-allowed"
                          title="종목 삭제"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
