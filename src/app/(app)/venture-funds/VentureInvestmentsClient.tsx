"use client";

import { Fragment, useCallback, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  Download,
  Plus,
  Trash2,
  TrendingUp,
  Upload,
} from "lucide-react";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import {
  computeVfMetrics,
  sumVfMetrics,
  type VfMetrics,
  type VfTxnType,
} from "@/lib/ventureInvestment";
import type { VfiItem, VfiTxnItem } from "@/lib/ventureInvestmentsQuery";
import UploadInvestmentsDialog from "./UploadInvestmentsDialog";

// ─── 표기 ───────────────────────────────────────────────────────────────────

const nf = new Intl.NumberFormat("ko-KR");
const won = (n: number | null | undefined) =>
  n === null || n === undefined ? "-" : nf.format(Math.round(n));
const signedWon = (n: number | null | undefined) =>
  n === null || n === undefined ? "-" : `${n > 0 ? "+" : ""}${nf.format(Math.round(n))}`;
const eok = (n: number | null | undefined) =>
  n === null || n === undefined
    ? "-"
    : `${(n / 1e8).toLocaleString("ko-KR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}억`;
const signedPct = (n: number | null) =>
  n === null || !Number.isFinite(n) ? "" : `${n > 0 ? "+" : ""}${n.toFixed(2)}%`;
const pnlColor = (n: number | null | undefined) =>
  n === null || n === undefined || Math.round(n) === 0
    ? "text-gray-700"
    : n > 0
      ? "text-rise"
      : "text-fall";
const fmtNav = (n: number | null) =>
  n === null ? "" : n.toLocaleString("ko-KR", { maximumFractionDigits: 4 });
const fmtDate = (iso: string | null) => (iso ? iso.slice(2).replace(/-/g, ".") : "-");

const TXN_LABEL: Record<VfTxnType, string> = {
  CONTRIBUTION: "납입",
  REDEMPTION: "매도",
  DISTRIBUTION: "분배금",
};

/** 수익률 — 분모가 0 이면 표시하지 않는다. */
function rate(pnl: number | null, base: number): number | null {
  if (pnl === null || base <= 0) return null;
  return (pnl / base) * 100;
}

// ─── 화면 ───────────────────────────────────────────────────────────────────

interface Props {
  investments: VfiItem[];
  /** YTD 기준 연도 (서버에서 KST 로 계산) */
  year: number;
  /** 오늘 KST YYYY-MM-DD (서버에서 계산 — 클라이언트에서 또 구하면 하이드레이션 불일치) */
  today: string;
}

export default function VentureInvestmentsClient({ investments, year, today }: Props) {
  const router = useRouter();
  const [uploadOpen, setUploadOpen] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [reportMode, setReportMode] = useState(false);
  const [navDate, setNavDate] = useState(today);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const busyRef = useRef(false);

  const rows = useMemo(
    () =>
      investments.map((inv) => ({
        inv,
        m: computeVfMetrics(
          {
            unitBase: inv.unitBase,
            openingNavPerUnit: inv.openingNavPerUnit,
            currentNavPerUnit: inv.currentNavPerUnit,
            txns: inv.txns,
          },
          year,
        ),
      })),
    [investments, year],
  );
  const total = useMemo(() => sumVfMetrics(rows.map((r) => r.m)), [rows]);

  /** 단가·담당자 저장. 저장 후 서버 데이터를 다시 읽어 모든 계산을 서버 기준으로 맞춘다. */
  const patch = useCallback(
    async (id: string, body: Record<string, unknown>) => {
      if (busyRef.current) return;
      busyRef.current = true;
      setError(null);
      try {
        const res = await fetch(`/api/venture-investments/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (!res.ok) {
          const b = await res.json().catch(() => ({}));
          setError(b.error ?? `저장 실패 (HTTP ${res.status})`);
          return;
        }
        router.refresh();
      } catch (e) {
        setError(e instanceof Error ? e.message : "네트워크 오류");
      } finally {
        busyRef.current = false;
      }
    },
    [router],
  );

  const exportRows = useCallback(() => {
    const head = [
      "펀드명",
      "투자원금",
      "현재 잔여 투자금액",
      "장부금액",
      "현재포지션",
      "평가손익",
      `YTD수익(분배반영, ${year})`,
      "누적수익",
      "운용사 담당자",
    ];
    const cell = (n: number | null) => (n === null ? "" : String(Math.round(n)));
    const body = rows.map(({ inv, m }) => [
      inv.name,
      cell(m.principal),
      cell(m.remainingPrincipal),
      cell(m.bookAmount),
      cell(m.currentPosition),
      cell(m.valuationPnl),
      cell(m.ytdPnl),
      cell(m.cumulativePnl),
      inv.managerContact ?? "",
    ]);
    body.push([
      "합계",
      cell(total.principal),
      cell(total.remainingPrincipal),
      cell(total.bookAmount),
      cell(total.currentPosition),
      cell(total.valuationPnl),
      cell(total.ytdPnl),
      cell(total.cumulativePnl),
      "",
    ]);
    return [head, ...body];
  }, [rows, total, year]);

  function downloadCsv() {
    const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const csv = exportRows()
      .map((r) => r.map(esc).join(","))
      .join("\r\n");
    // BOM 을 붙여야 엑셀이 UTF-8 로 열어 한글이 깨지지 않는다.
    const blob = new Blob([`﻿${csv}`], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `코벤펀드_수익현황_${navDate}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function copyTable() {
    // 탭 구분이면 엑셀·파워포인트에 그대로 붙는다.
    const tsv = exportRows()
      .map((r) => r.join("\t"))
      .join("\n");
    try {
      await navigator.clipboard.writeText(tsv);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setError("클립보드에 복사하지 못했습니다. CSV 내려받기를 써 주세요.");
    }
  }

  const missingNav = rows.filter((r) => r.inv.currentNavPerUnit === null).length;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-gray-900">코벤펀드 수익현황</h1>
          <p className="text-xs text-gray-500 mt-1">
            수익증권 기준가로 평가 · YTD 는 {year}년 연초 장부단가 대비 (분배금 반영)
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" onClick={() => setReportMode((v) => !v)}>
            {reportMode ? "입력 보기" : "보고용 보기"}
          </Button>
          <Button size="sm" variant="ghost" onClick={copyTable} disabled={rows.length === 0}>
            <ClipboardCopy className="h-4 w-4" />
            {copied ? "복사했습니다" : "표 복사"}
          </Button>
          <Button size="sm" variant="ghost" onClick={downloadCsv} disabled={rows.length === 0}>
            <Download className="h-4 w-4" />
            CSV
          </Button>
          <Button size="sm" onClick={() => setUploadOpen(true)}>
            <Upload className="h-4 w-4" />
            수익내역 업로드
          </Button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {rows.length === 0 ? (
        <Card className="border-dashed border-2 border-gray-200">
          <div className="text-center py-12 px-4">
            <TrendingUp className="h-8 w-8 text-gray-300 mx-auto mb-3" />
            <p className="text-gray-700 font-medium">아직 올린 수익내역이 없습니다.</p>
            <p className="text-sm text-gray-500 mt-1 mb-5">
              펀드별 납입·매도·분배금이 적힌 수익내역 엑셀을 올리면 투자원금과 잔여
              투자금액을 읽어 옵니다. 그다음 연초 장부단가와 현재 기준가를 넣으면 평가손익과
              YTD·누적 수익이 계산됩니다.
            </p>
            <Button onClick={() => setUploadOpen(true)}>
              <Upload className="h-4 w-4" />
              수익내역 업로드
            </Button>
          </div>
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <Kpi label="투자원금" value={eok(total.principal)} sub={`${rows.length}개 펀드`} />
            <Kpi
              label="현재포지션"
              value={eok(total.currentPosition)}
              sub={
                missingNav > 0
                  ? `${missingNav}개 펀드 기준가 미입력`
                  : `잔여원금 ${eok(total.remainingPrincipal)}`
              }
            />
            <Kpi
              label={`YTD수익 (${year})`}
              value={total.ytdPnl === null ? "-" : `${total.ytdPnl > 0 ? "+" : ""}${eok(total.ytdPnl)}`}
              valueClass={pnlColor(total.ytdPnl)}
              sub={[
                `분배금 ${eok(total.ytdDistribution)} 포함`,
                signedPct(rate(total.ytdPnl, total.openingBookAmount + total.ytdContribution)),
              ]
                .filter(Boolean)
                .join(" · ")}
            />
            <Kpi
              label="누적수익"
              value={
                total.cumulativePnl === null
                  ? "-"
                  : `${total.cumulativePnl > 0 ? "+" : ""}${eok(total.cumulativePnl)}`
              }
              valueClass={pnlColor(total.cumulativePnl)}
              sub={[
                `실현 ${eok(total.cumulativeRealized)}`,
                `분배 ${eok(total.cumulativeDistribution)}`,
                signedPct(rate(total.cumulativePnl, total.principal)),
              ]
                .filter(Boolean)
                .join(" · ")}
            />
          </div>

          {!reportMode && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
              <label htmlFor="vfi-nav-date" className="font-medium text-gray-700">
                기준가 일자
              </label>
              <input
                id="vfi-nav-date"
                type="date"
                value={navDate}
                onChange={(e) => setNavDate(e.target.value)}
                className="h-8 px-2 text-sm border border-gray-300 rounded focus:outline-none focus:border-[#0A2A5E] focus:ring-1 focus:ring-[#0A2A5E]"
              />
              <span>— 아래 표에서 현재 단가를 고치면 이 날짜로 저장됩니다.</span>
            </div>
          )}

          <PnlTable
            rows={rows}
            total={total}
            year={year}
            reportMode={reportMode}
            navDate={navDate}
            openId={openId}
            onToggle={(id) => setOpenId((cur) => (cur === id ? null : id))}
            onPatch={patch}
            onChanged={() => router.refresh()}
            onError={setError}
            today={today}
          />

          <p className="text-xs text-gray-400">
            평가손익 = 현재포지션 − 장부금액. YTD수익 = (현재포지션 + 올해 회수금액 + 올해
            분배금) − (연초 장부금액 + 올해 납입금액). 누적수익 = 미실현손익 + 전체 매도차익 +
            전체 분배금. 매도 시 줄어드는 원금은 평균취득단가(총납입금액 ÷ 총취득좌수) 기준입니다.
          </p>
        </>
      )}

      {uploadOpen && (
        <UploadInvestmentsDialog
          investments={investments}
          onClose={() => setUploadOpen(false)}
          onSaved={() => {
            setUploadOpen(false);
            router.refresh();
          }}
        />
      )}
    </div>
  );
}

function Kpi({
  label,
  value,
  sub,
  valueClass,
}: {
  label: string;
  value: string;
  sub?: React.ReactNode;
  valueClass?: string;
}) {
  return (
    <Card className="p-4">
      <p className="text-xs text-gray-500">{label}</p>
      <p className={cn("mt-1 text-xl font-bold tabular-nums", valueClass ?? "text-gray-900")}>
        {value}
      </p>
      {sub && <p className="mt-0.5 text-xs text-gray-500 tabular-nums">{sub}</p>}
    </Card>
  );
}

// ─── 수익현황 표 ────────────────────────────────────────────────────────────

// 가로 스크롤이 생겨도 펀드명 칸은 왼쪽에 붙여 둔다 (어느 줄의 숫자인지 놓치지 않게).
const STICKY = "sticky left-0 z-10 border-r border-gray-100";
const TH = "px-2.5 py-3 text-right whitespace-nowrap";
const TD = "px-2.5 py-2.5 text-right tabular-nums whitespace-nowrap";

interface Row {
  inv: VfiItem;
  m: VfMetrics;
}

function PnlTable({
  rows,
  total,
  year,
  reportMode,
  navDate,
  openId,
  onToggle,
  onPatch,
  onChanged,
  onError,
  today,
}: {
  rows: Row[];
  total: VfMetrics;
  year: number;
  reportMode: boolean;
  navDate: string;
  openId: string | null;
  onToggle: (id: string) => void;
  onPatch: (id: string, body: Record<string, unknown>) => Promise<void>;
  onChanged: () => void;
  onError: (msg: string | null) => void;
  today: string;
}) {
  const colCount = reportMode ? 9 : 12;

  return (
    <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-gray-100 bg-gray-50 text-xs font-semibold text-gray-500">
              <th className={cn("px-3 py-3 text-left whitespace-nowrap", STICKY, "bg-gray-50")}>
                펀드명
              </th>
              <th className={TH}>투자원금</th>
              <th className={TH}>
                현재 잔여
                <br />
                투자금액
              </th>
              {!reportMode && <th className={TH}>연초 장부단가</th>}
              <th className={TH}>장부금액</th>
              {!reportMode && <th className={TH}>현재 단가</th>}
              <th className={TH}>현재포지션</th>
              <th className={TH}>평가손익</th>
              <th className={TH}>
                YTD수익
                <br />
                <span className="font-normal text-gray-400">({year} 분배반영)</span>
              </th>
              <th className={TH}>누적수익</th>
              <th className="px-3 py-3 text-left whitespace-nowrap">운용사 담당자</th>
              {!reportMode && <th className="px-3 py-3" />}
            </tr>
          </thead>

          <tbody className="divide-y divide-gray-50">
            {rows.map(({ inv, m }) => {
              const open = openId === inv.id;
              return (
                <Fragment key={inv.id}>
                  <tr className={cn("group", open ? "bg-blue-50/50" : "hover:bg-gray-50")}>
                    <td
                      className={cn(
                        "px-3 py-2.5 min-w-[190px]",
                        STICKY,
                        open ? "bg-[#f4f8fe]" : "bg-white group-hover:bg-gray-50",
                      )}
                    >
                      <div className="flex items-start gap-1.5">
                        {!reportMode && (
                          <button
                            onClick={() => onToggle(inv.id)}
                            className="mt-0.5 text-gray-400 hover:text-gray-700"
                            aria-label="거래내역 보기"
                            aria-expanded={open}
                          >
                            {open ? (
                              <ChevronDown className="h-4 w-4" />
                            ) : (
                              <ChevronRight className="h-4 w-4" />
                            )}
                          </button>
                        )}
                        <div>
                          <p className="font-medium text-gray-900">{inv.name}</p>
                          <p className="text-xs text-gray-400">
                            {[
                              inv.manager,
                              inv.currentNavDate && `단가 ${fmtDate(inv.currentNavDate)}`,
                            ]
                              .filter(Boolean)
                              .join(" · ") || "운용사 미기재"}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className={cn(TD, "text-gray-700")}>{won(m.principal)}</td>
                    <td className={cn(TD, "text-gray-700")}>{won(m.remainingPrincipal)}</td>
                    {!reportMode && (
                      <td className={cn(TD, "px-2")}>
                        <NavInput
                          value={inv.openingNavPerUnit}
                          placeholder={inv.unitBase === 1 ? "1.0000" : "1000"}
                          ariaLabel={`${inv.name} 연초 장부단가`}
                          onCommit={(v) => onPatch(inv.id, { openingNavPerUnit: v })}
                        />
                      </td>
                    )}
                    <td className={cn(TD, "text-gray-900")}>
                      {won(m.bookAmount)}
                      {m.bookAmountFromPrincipal && m.remainingUnits > 0 && (
                        <span
                          className="ml-0.5 text-gray-400"
                          title="연초 장부단가가 없어 잔여 투자금액을 장부금액으로 표시"
                        >
                          *
                        </span>
                      )}
                    </td>
                    {!reportMode && (
                      <td className={cn(TD, "px-2")}>
                        <NavInput
                          value={inv.currentNavPerUnit}
                          placeholder={inv.unitBase === 1 ? "1.0000" : "1000"}
                          ariaLabel={`${inv.name} 현재 단가`}
                          onCommit={(v) =>
                            onPatch(inv.id, {
                              currentNavPerUnit: v,
                              currentNavDate: v === null ? null : navDate,
                            })
                          }
                        />
                      </td>
                    )}
                    <td className={cn(TD, "font-medium text-gray-900")}>
                      {won(m.currentPosition)}
                    </td>
                    <td className={cn(TD, pnlColor(m.valuationPnl))}>
                      {signedWon(m.valuationPnl)}
                    </td>
                    <td className={cn(TD, pnlColor(m.ytdPnl))}>
                      {signedWon(m.ytdPnl)}
                      <span className="block text-xs opacity-70">
                        {signedPct(rate(m.ytdPnl, m.openingBookAmount + m.ytdContribution))}
                      </span>
                    </td>
                    <td className={cn(TD, pnlColor(m.cumulativePnl))}>
                      {signedWon(m.cumulativePnl)}
                      <span className="block text-xs opacity-70">
                        {signedPct(rate(m.cumulativePnl, m.principal))}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      {reportMode ? (
                        <span className="text-gray-700">{inv.managerContact ?? "-"}</span>
                      ) : (
                        <TextInput
                          value={inv.managerContact}
                          placeholder="담당자"
                          ariaLabel={`${inv.name} 운용사 담당자`}
                          onCommit={(v) => onPatch(inv.id, { managerContact: v })}
                        />
                      )}
                    </td>
                    {!reportMode && (
                      <td className="px-3 py-2.5 text-right">
                        <button
                          onClick={() => onToggle(inv.id)}
                          className="text-xs text-[#0A2A5E] hover:underline whitespace-nowrap"
                        >
                          거래 {inv.txns.length}
                        </button>
                      </td>
                    )}
                  </tr>

                  {open && !reportMode && (
                    <tr className="bg-blue-50/30">
                      <td colSpan={colCount} className="px-3 py-4">
                        <TxnPanel
                          inv={inv}
                          m={m}
                          today={today}
                          onChanged={onChanged}
                          onError={onError}
                        />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>

          {rows.length > 1 && (
            <tfoot>
              <tr className="border-t-2 border-gray-200 bg-gray-50 font-semibold text-gray-900">
                <td className={cn("px-3 py-3 whitespace-nowrap", STICKY, "bg-gray-50")}>
                  합계 {rows.length}개 펀드
                </td>
                <td className={TD}>{won(total.principal)}</td>
                <td className={TD}>{won(total.remainingPrincipal)}</td>
                {!reportMode && <td className={TD} />}
                <td className={TD}>
                  {won(total.bookAmount)}
                  {total.bookAmountFromPrincipal && (
                    <span
                      className="ml-0.5 font-normal text-gray-400"
                      title="연초 장부단가가 없는 펀드는 잔여 투자금액을 장부금액으로 더했습니다"
                    >
                      *
                    </span>
                  )}
                </td>
                {!reportMode && <td className={TD} />}
                <td className={TD}>{won(total.currentPosition)}</td>
                <td className={cn(TD, pnlColor(total.valuationPnl))}>
                  {signedWon(total.valuationPnl)}
                </td>
                <td className={cn(TD, pnlColor(total.ytdPnl))}>{signedWon(total.ytdPnl)}</td>
                <td className={cn(TD, pnlColor(total.cumulativePnl))}>
                  {signedWon(total.cumulativePnl)}
                </td>
                <td className="px-3 py-3" />
                {!reportMode && <td className="px-3 py-3" />}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}

// ─── 인라인 입력 ────────────────────────────────────────────────────────────

/**
 * 단가 입력. 포커스를 벗어나거나 Enter 를 누를 때만 저장한다
 * (한 글자마다 저장하면 "10" 을 치는 중간에 단가 1 로 저장된다).
 */
function NavInput({
  value,
  placeholder,
  ariaLabel,
  onCommit,
}: {
  value: number | null;
  placeholder: string;
  ariaLabel: string;
  onCommit: (v: number | null) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? fmtNav(value);

  function commit() {
    if (draft === null) return;
    const cleaned = draft.replace(/,/g, "").trim();
    const next = cleaned === "" ? null : Number(cleaned);
    setDraft(null);
    if (next !== null && (!Number.isFinite(next) || next <= 0)) return;
    if (next === value) return;
    onCommit(next);
  }

  return (
    <input
      value={shown}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") setDraft(null);
      }}
      inputMode="decimal"
      placeholder={placeholder}
      aria-label={ariaLabel}
      className="w-20 h-8 px-1.5 text-sm text-right tabular-nums border border-gray-300 rounded focus:outline-none focus:border-[#0A2A5E] focus:ring-1 focus:ring-[#0A2A5E]"
    />
  );
}

function TextInput({
  value,
  placeholder,
  ariaLabel,
  onCommit,
}: {
  value: string | null;
  placeholder: string;
  ariaLabel: string;
  onCommit: (v: string | null) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? value ?? "";

  function commit() {
    if (draft === null) return;
    const next = draft.trim() || null;
    setDraft(null);
    if (next === (value ?? null)) return;
    onCommit(next);
  }

  return (
    <input
      value={shown}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") setDraft(null);
      }}
      placeholder={placeholder}
      aria-label={ariaLabel}
      className="w-24 h-8 px-2 text-sm border border-gray-300 rounded focus:outline-none focus:border-[#0A2A5E] focus:ring-1 focus:ring-[#0A2A5E]"
    />
  );
}

// ─── 거래내역 패널 ──────────────────────────────────────────────────────────

function TxnPanel({
  inv,
  m,
  today,
  onChanged,
  onError,
}: {
  inv: VfiItem;
  m: VfMetrics;
  today: string;
  onChanged: () => void;
  onError: (msg: string | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [type, setType] = useState<VfTxnType>("REDEMPTION");
  const [txnDate, setTxnDate] = useState(today);
  const [amount, setAmount] = useState("");
  const [nav, setNav] = useState("");
  const [units, setUnits] = useState("");
  const [note, setNote] = useState("");

  const amountNum = Number(amount.replace(/,/g, "")) || 0;
  const navNum = Number(nav.replace(/,/g, "")) || 0;
  const unitsNum = Number(units.replace(/,/g, "")) || 0;
  // 좌수를 비워 두면 기준가로 역산한다 — 저장 전에 그 값을 보여 준다.
  const derivedUnits =
    type === "DISTRIBUTION"
      ? null
      : unitsNum > 0
        ? unitsNum
        : navNum > 0 && amountNum > 0
          ? (amountNum * inv.unitBase) / navNum
          : null;
  const canAdd =
    amountNum > 0 && (type === "DISTRIBUTION" || derivedUnits !== null) && !busy;

  async function add() {
    setBusy(true);
    onError(null);
    try {
      const res = await fetch(`/api/venture-investments/${inv.id}/txns`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          txnDate,
          type,
          amount: Math.round(amountNum),
          units: unitsNum > 0 ? unitsNum : null,
          navPerUnit: navNum > 0 ? navNum : null,
          note: note.trim() || null,
        }),
      });
      if (!res.ok) {
        const b = await res.json().catch(() => ({}));
        onError(b.error ?? `추가 실패 (HTTP ${res.status})`);
        return;
      }
      setAmount("");
      setNav("");
      setUnits("");
      setNote("");
      onChanged();
    } catch (e) {
      onError(e instanceof Error ? e.message : "네트워크 오류");
    } finally {
      setBusy(false);
    }
  }

  async function remove(txn: VfiTxnItem) {
    if (!confirm(`${txn.txnDate} ${TXN_LABEL[txn.type]} ${won(txn.amount)}원 거래를 지울까요?`))
      return;
    setBusy(true);
    onError(null);
    try {
      const res = await fetch(`/api/venture-investments/${inv.id}/txns/${txn.id}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const b = await res.json().catch(() => ({}));
        onError(b.error ?? `삭제 실패 (HTTP ${res.status})`);
        return;
      }
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  const inputCls =
    "h-8 px-2 text-sm border border-gray-300 rounded focus:outline-none focus:border-[#0A2A5E] focus:ring-1 focus:ring-[#0A2A5E]";

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-gray-600 tabular-nums">
        <span>
          취득좌수 <b className="text-gray-900">{won(m.contributedUnits)}</b>
        </span>
        <span>
          잔여좌수 <b className="text-gray-900">{won(m.remainingUnits)}</b>
        </span>
        <span>
          평균취득단가{" "}
          <b className="text-gray-900">
            {m.avgCostPerUnit === null
              ? "-"
              : (m.avgCostPerUnit * inv.unitBase).toLocaleString("ko-KR", {
                  maximumFractionDigits: 2,
                })}
          </b>
        </span>
        <span>
          기준가 단위 <b className="text-gray-900">{nf.format(inv.unitBase)}좌</b>
        </span>
        <span>
          누적 분배금 <b className="text-gray-900">{won(m.cumulativeDistribution)}</b>
        </span>
        <span>
          누적 실현손익{" "}
          <b className={pnlColor(m.cumulativeRealized)}>{signedWon(m.cumulativeRealized)}</b>
        </span>
      </div>

      <div className="bg-white rounded-lg border border-gray-200 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-gray-50 border-b border-gray-100 text-xs font-semibold text-gray-500">
              <th className="px-3 py-2 text-left whitespace-nowrap">거래일</th>
              <th className="px-3 py-2 text-left whitespace-nowrap">유형</th>
              <th className="px-3 py-2 text-right whitespace-nowrap">금액</th>
              <th className="px-3 py-2 text-right whitespace-nowrap">증감좌수</th>
              <th className="px-3 py-2 text-right whitespace-nowrap">기준가</th>
              <th className="px-3 py-2 text-left whitespace-nowrap">내용</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-50">
            {inv.txns.length === 0 && (
              <tr>
                <td colSpan={7} className="px-3 py-4 text-center text-gray-400">
                  거래내역이 없습니다.
                </td>
              </tr>
            )}
            {inv.txns.map((t) => (
              <tr key={t.id} className="hover:bg-gray-50">
                <td className="px-3 py-2 tabular-nums text-gray-700 whitespace-nowrap">
                  {t.txnDate}
                </td>
                <td className="px-3 py-2 whitespace-nowrap">
                  <span
                    className={cn(
                      "inline-flex px-1.5 py-0.5 rounded text-[11px] font-medium",
                      t.type === "CONTRIBUTION"
                        ? "bg-blue-50 text-[#0A2A5E]"
                        : t.type === "REDEMPTION"
                          ? "bg-orange-50 text-[#e55a25]"
                          : "bg-green-50 text-green-700",
                    )}
                  >
                    {TXN_LABEL[t.type]}
                  </span>
                </td>
                <td className="px-3 py-2 text-right tabular-nums text-gray-900 whitespace-nowrap">
                  {won(t.amount)}
                </td>
                <td className="px-3 py-2 text-right tabular-nums text-gray-700 whitespace-nowrap">
                  {t.units === null ? "-" : won(t.units)}
                </td>
                <td className="px-3 py-2 text-right tabular-nums text-gray-700 whitespace-nowrap">
                  {fmtNav(t.navPerUnit) || "-"}
                </td>
                <td className="px-3 py-2 text-gray-500">{t.note ?? "-"}</td>
                <td className="px-3 py-2 text-right">
                  <button
                    onClick={() => remove(t)}
                    disabled={busy}
                    className="text-gray-300 hover:text-red-600 disabled:opacity-50"
                    aria-label="거래 삭제"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <Field label="거래일">
          <input
            type="date"
            value={txnDate}
            onChange={(e) => setTxnDate(e.target.value)}
            className={cn(inputCls, "w-36")}
            aria-label="거래일"
          />
        </Field>
        <Field label="유형">
          <select
            value={type}
            onChange={(e) => setType(e.target.value as VfTxnType)}
            className={cn(inputCls, "w-24")}
            aria-label="거래 유형"
          >
            <option value="REDEMPTION">매도</option>
            <option value="DISTRIBUTION">분배금</option>
            <option value="CONTRIBUTION">납입</option>
          </select>
        </Field>
        <Field label={type === "CONTRIBUTION" ? "납입금액" : "회수금액"}>
          <input
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            inputMode="numeric"
            placeholder="원"
            className={cn(inputCls, "w-36 text-right tabular-nums")}
            aria-label="금액"
          />
        </Field>
        {type !== "DISTRIBUTION" && (
          <>
            <Field label="기준가">
              <input
                value={nav}
                onChange={(e) => setNav(e.target.value)}
                inputMode="decimal"
                placeholder={inv.unitBase === 1 ? "1.0000" : "1000"}
                className={cn(inputCls, "w-24 text-right tabular-nums")}
                aria-label="기준가"
              />
            </Field>
            <Field label="좌수 (비우면 기준가로 역산)">
              <input
                value={units}
                onChange={(e) => setUnits(e.target.value)}
                inputMode="numeric"
                placeholder={derivedUnits === null ? "좌수" : won(derivedUnits)}
                className={cn(inputCls, "w-36 text-right tabular-nums")}
                aria-label="증감좌수"
              />
            </Field>
          </>
        )}
        <Field label="내용">
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="(선택)"
            className={cn(inputCls, "w-32")}
            aria-label="내용"
          />
        </Field>
        <Button size="sm" onClick={add} disabled={!canAdd} loading={busy}>
          <Plus className="h-4 w-4" />
          거래 추가
        </Button>
      </div>

      {type === "REDEMPTION" && derivedUnits !== null && (
        <p className="text-xs text-gray-500 tabular-nums">
          매도 좌수 {won(derivedUnits)} · 매도 후 잔여좌수{" "}
          {won(m.remainingUnits - derivedUnits)}
          {m.remainingUnits - derivedUnits < -0.5 && (
            <span className="ml-1 text-red-600">— 보유 좌수보다 많습니다.</span>
          )}
        </p>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] text-gray-500">{label}</span>
      {children}
    </label>
  );
}
