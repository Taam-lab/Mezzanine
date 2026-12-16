"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, FileSpreadsheet, Pencil, RefreshCw, Search, Trash2, Upload, X } from "lucide-react";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import type { VfAssetClass } from "@/lib/ventureFundParse";
import type { VfFundItem, VfHoldingItem } from "@/lib/ventureFundsQuery";
import UploadStatementsDialog from "./UploadStatementsDialog";

// ─── 표기 ───────────────────────────────────────────────────────────────────

const nf = new Intl.NumberFormat("ko-KR");
const won = (n: number | null | undefined) =>
  n === null || n === undefined ? "-" : nf.format(Math.round(n));
const eok = (n: number | null | undefined) =>
  n === null || n === undefined
    ? "-"
    : `${(n / 1e8).toLocaleString("ko-KR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}억`;
const pct = (n: number | null, digits = 1) =>
  n === null || !Number.isFinite(n) ? "-" : `${n.toFixed(digits)}%`;
const signedPct = (n: number | null) =>
  n === null || !Number.isFinite(n) ? "-" : `${n > 0 ? "+" : ""}${n.toFixed(2)}%`;
const signedWon = (n: number | null) =>
  n === null ? "-" : `${n > 0 ? "+" : ""}${nf.format(Math.round(n))}`;
const pnlColor = (n: number | null) =>
  n === null || n === 0 ? "text-gray-700" : n > 0 ? "text-rise" : "text-fall";
const fmtPrice = (n: number | null) =>
  n === null ? "-" : n.toLocaleString("ko-KR", { maximumFractionDigits: 2 });
const fmtDate = (iso: string) => iso.replace(/-/g, ".");

// ─── 화면 묶음 ──────────────────────────────────────────────────────────────
//
// DB 에는 명세부의 종목별 원본(자산군 6종)을 그대로 두고, 화면에서만 세 덩어리로 묶는다.
//  - 채권: 메자닌(CB·EB·BW)과 일반 채권 — 종목별로 보여준다
//  - 주식: 합계 한 줄
//  - 기타자산: 예금·REPO·전단채·스왑·미수/미지급 등 나머지 전부 — 합계 한 줄

type ViewGroup = "BOND" | "STOCK" | "OTHER";

const VIEW_GROUPS: ViewGroup[] = ["BOND", "STOCK", "OTHER"];
const VIEW_LABEL: Record<ViewGroup, string> = { BOND: "채권", STOCK: "주식", OTHER: "기타자산" };

function viewGroupOf(c: VfAssetClass): ViewGroup {
  if (c === "MEZZ" || c === "BOND") return "BOND";
  if (c === "STOCK") return "STOCK";
  return "OTHER";
}

// ─── 집계 ───────────────────────────────────────────────────────────────────

interface Bucket {
  mv: number;
  acq: number;
  count: number;
}

interface FundSummary {
  byGroup: Record<ViewGroup, Bucket>;
  totalMv: number;
  /** 채권 + 주식 (손익을 보는 투자자산) */
  invested: Bucket;
  /** 비중의 분모. 순자산이 없으면 평가금액 합계. */
  base: number;
}

function emptyBucket(): Bucket {
  return { mv: 0, acq: 0, count: 0 };
}

function summarize(st: VfFundItem): FundSummary {
  const byGroup = { BOND: emptyBucket(), STOCK: emptyBucket(), OTHER: emptyBucket() };
  let totalMv = 0;
  for (const h of st.holdings) {
    const b = byGroup[viewGroupOf(h.assetClass)];
    b.mv += h.marketValue;
    b.acq += h.acquisitionAmount ?? 0;
    b.count += 1;
    totalMv += h.marketValue;
  }
  const invested = {
    mv: byGroup.BOND.mv + byGroup.STOCK.mv,
    acq: byGroup.BOND.acq + byGroup.STOCK.acq,
    count: byGroup.BOND.count + byGroup.STOCK.count,
  };
  return { byGroup, totalMv, invested, base: st.nav ?? totalMv };
}

/**
 * 출자원금. 명세부에 설정액·원본액·좌수가 적혀 있으면 그 값을 쓴다.
 * 없으면 순자산 ÷ 기준가 로 좌수를 역산한다 — 한국 사모펀드는 1좌가 1원이라
 * 좌수가 곧 원본액이다. 역산한 값은 기준가 소수점 자리수만큼 오차가 있어 표시에
 * 별표를 붙인다.
 */
function contributed(f: VfFundItem): { value: number | null; derived: boolean } {
  if (f.setupAmount !== null) return { value: f.setupAmount, derived: false };
  if (f.units !== null) return { value: f.units, derived: false };
  if (f.nav !== null && f.navPerUnit) return { value: (f.nav / f.navPerUnit) * 1000, derived: true };
  return { value: null, derived: false };
}

function pnlOf(acq: number | null, mv: number): { pnl: number | null; rate: number | null } {
  if (!acq) return { pnl: null, rate: null };
  const pnl = mv - acq;
  return { pnl, rate: (pnl / acq) * 100 };
}

// ─── 종목 검색 ──────────────────────────────────────────────────────────────
//
// "팬스타" 처럼 일부만 쳐도 걸리게 띄어쓰기·기호를 떼고 부분일치로 찾는다.
// 종목명(명세부 원문)·기초자산 회사명·종목코드를 모두 훑으므로, 같은 회사를
// 어떤 펀드는 CB 로 어떤 펀드는 주식으로 들고 있어도 한 번에 나온다.

const searchKey = (s: string) => s.replace(/[\s.·,'"()\-]/g, "").toLowerCase();

interface SearchHit {
  fund: VfFundItem;
  holding: VfHoldingItem;
  /** 그 펀드 순자산 대비 비중 */
  weight: number | null;
}

function searchHoldings(funds: VfFundItem[], query: string): SearchHit[] {
  const q = searchKey(query);
  if (q.length < 1) return [];
  const hits: SearchHit[] = [];
  for (const f of funds) {
    const base = f.nav ?? f.holdings.reduce((a, h) => a + h.marketValue, 0);
    for (const h of f.holdings) {
      const hay = searchKey(
        [h.name, h.underlyingName ?? "", h.underlyingTicker ?? "", h.code ?? ""].join(" "),
      );
      if (!hay.includes(q)) continue;
      hits.push({ fund: f, holding: h, weight: base ? (h.marketValue / base) * 100 : null });
    }
  }
  return hits.sort((a, b) => b.holding.marketValue - a.holding.marketValue);
}

// ─── 화면 ───────────────────────────────────────────────────────────────────

export default function VentureFundsClient({ funds }: { funds: VfFundItem[] }) {
  const router = useRouter();
  const [uploadOpen, setUploadOpen] = useState(false);
  const [fundId, setFundId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<VfHoldingItem | null>(null);

  const selected = funds.find((f) => f.id === fundId) ?? funds[0] ?? null;
  const summaries = useMemo(() => new Map(funds.map((f) => [f.id, summarize(f)])), [funds]);
  const hits = useMemo(() => searchHoldings(funds, query.trim()), [funds, query]);
  const searching = query.trim().length > 0;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-gray-900">신탁재산명세부</h1>
          <p className="text-xs text-gray-500 mt-1">
            펀드가 담고 있는 자산 · 펀드별 최신 명세부 기준
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <UnderlyingButton onDone={() => router.refresh()} disabled={funds.length === 0} />
          <Button size="sm" onClick={() => setUploadOpen(true)}>
            <Upload className="h-4 w-4" />
            명세부 업로드
          </Button>
        </div>
      </div>

      {funds.length > 0 && (
        <div className="relative max-w-xl">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="보유종목 검색 — 종목명·기초자산·종목코드 (예: 팬스타)"
            aria-label="보유종목 검색"
            className="w-full h-10 pl-9 pr-9 text-sm border border-gray-300 rounded-lg focus:outline-none focus:border-[#0A2A5E] focus:ring-1 focus:ring-[#0A2A5E]"
          />
          {query && (
            <button
              onClick={() => setQuery("")}
              aria-label="검색어 지우기"
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-gray-400 hover:text-gray-700 hover:bg-gray-100"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      )}

      {funds.length === 0 ? (
        <Card className="border-dashed border-2 border-gray-200">
          <div className="text-center py-12 px-4">
            <FileSpreadsheet className="h-8 w-8 text-gray-300 mx-auto mb-3" />
            <p className="text-gray-700 font-medium">아직 올린 명세부가 없습니다.</p>
            <p className="text-sm text-gray-500 mt-1 mb-5">
              월말에 받은 신탁재산명세부(.xlsx, .xls)를 올리면 펀드별 보유종목·보유금액·평가금액을
              보여줍니다. 여러 파일을 한 번에 올릴 수 있습니다.
            </p>
            <Button onClick={() => setUploadOpen(true)}>
              <Upload className="h-4 w-4" />
              명세부 업로드
            </Button>
          </div>
        </Card>
      ) : searching ? (
        <SearchResults
          query={query.trim()}
          hits={hits}
          onEdit={setEditing}
          onOpenFund={(f) => {
            setFundId(f.id);
            setQuery("");
          }}
        />
      ) : (
        <>
          <FundOverview
            funds={funds}
            summaries={summaries}
            selectedId={selected?.id ?? null}
            onSelect={(f) => setFundId(f.id)}
          />
          {selected && (
            <FundDetail
              key={`${selected.id}-${selected.baseDate}`}
              fund={selected}
              summary={summaries.get(selected.id)!}
              onEdit={setEditing}
            />
          )}
        </>
      )}

      {editing && (
        <UnderlyingDialog
          holding={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            router.refresh();
          }}
        />
      )}

      {uploadOpen && (
        <UploadStatementsDialog
          funds={funds}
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

// ─── 기초자산 찾기 ──────────────────────────────────────────────────────────

/**
 * 보유종목의 기초자산(발행회사)과 종목코드를 채운다.
 * 종목코드는 네이버 종목검색에 물어야 해서 한 요청에 몇십 개씩만 처리한다 —
 * remaining 이 0 이 될 때까지 이어서 부른다.
 */
function UnderlyingButton({ onDone, disabled }: { onDone: () => void; disabled?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setNote(null);
    try {
      let looked = 0;
      let last: {
        companies: number;
        resolvedCompanies: number;
        withTicker: number;
        ebUnconfirmed?: number;
        corpCodeFilled?: number;
        corpCodeReason?: string;
      } | null = null;
      // 남은 게 없을 때까지 이어 부른다. 무한루프 방지로 횟수 상한을 둔다.
      for (let i = 0; i < 20; i++) {
        const res = await fetch("/api/venture-funds/underlyings", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ limit: 40 }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          setNote(body.error ?? `실패 (HTTP ${res.status})`);
          return;
        }
        looked += body.looked ?? 0;
        last = body;
        if (!body.remaining) break;
      }
      if (last) {
        const eb = last.ebUnconfirmed ?? 0;
        const corp = last.corpCodeFilled ?? 0;
        setNote(
          `보유종목 ${last.withTicker}건에 종목코드 반영` +
            (looked ? ` · 새로 조회 ${looked}건` : "") +
            (corp
              ? ` · 공시용 기업코드 ${corp}건`
              : last.corpCodeReason
                ? ` · 기업코드 못 채움 (${last.corpCodeReason})`
                : "") +
            (eb ? ` · EB ${eb}건 교환대상 확인 필요` : ""),
        );
      }
      onDone();
    } catch (e) {
      setNote(e instanceof Error ? e.message : "네트워크 오류");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-2">
      {note && <span className="text-xs text-gray-500">{note}</span>}
      <Button size="sm" variant="ghost" onClick={run} loading={busy} disabled={disabled || busy}>
        <RefreshCw className="h-4 w-4" />
        기초자산 찾기
      </Button>
    </div>
  );
}

// ─── 종목 검색 결과 ─────────────────────────────────────────────────────────

function SearchResults({
  query,
  hits,
  onOpenFund,
  onEdit,
}: {
  query: string;
  hits: SearchHit[];
  onOpenFund: (f: VfFundItem) => void;
  onEdit: (h: VfHoldingItem) => void;
}) {
  const total = hits.reduce((a, h) => a + h.holding.marketValue, 0);
  const fundCount = new Set(hits.map((h) => h.fund.id)).size;

  if (hits.length === 0) {
    return (
      <Card className="border-dashed border-2 border-gray-200">
        <div className="text-center py-10 px-4">
          <Search className="h-7 w-7 text-gray-300 mx-auto mb-3" />
          <p className="text-gray-700 font-medium">
            「{query}」를 담고 있는 펀드가 없습니다.
          </p>
          <p className="text-sm text-gray-500 mt-1">
            종목명·기초자산 회사명·종목코드로 찾습니다. 기초자산이 비어 있다면 위의 &ldquo;기초자산
            찾기&rdquo;를 먼저 눌러 보세요.
          </p>
        </div>
      </Card>
    );
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-gray-600">
        「<b className="text-gray-900">{query}</b>」 — {fundCount}개 펀드 · {hits.length}건 ·
        평가금액 합계 <b className="text-gray-900 tabular-nums">{won(total)}</b>
      </p>

      <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 bg-gray-50 text-xs font-semibold text-gray-500">
                <th className="px-4 py-3 text-left whitespace-nowrap">펀드</th>
                <th className="px-4 py-3 text-left whitespace-nowrap">종목</th>
                <th className="px-4 py-3 text-left whitespace-nowrap">기초자산</th>
                <th className="px-4 py-3 text-right whitespace-nowrap">액면/수량</th>
                <th className="px-4 py-3 text-right whitespace-nowrap">보유금액</th>
                <th className="px-4 py-3 text-right whitespace-nowrap">평가금액</th>
                <th className="px-4 py-3 text-right whitespace-nowrap">비중</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {hits.map(({ fund, holding: h, weight }) => (
                <tr key={`${fund.id}-${h.id}`} className="hover:bg-gray-50">
                  <td className="px-4 py-2.5 min-w-[200px]">
                    <button
                      onClick={() => onOpenFund(fund)}
                      className="text-left font-medium text-[#0A2A5E] hover:underline"
                      title="이 펀드 명세부 보기"
                    >
                      {fund.name}
                    </button>
                    <p className="text-xs text-gray-400">
                      {[fund.manager, `기준일 ${fmtDate(fund.baseDate)}`]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </td>
                  <td className="px-4 py-2.5 min-w-[180px]">
                    <div className="flex items-center gap-1.5">
                      {h.mezzType && (
                        <span className="inline-flex px-1.5 py-0.5 rounded text-[10px] font-semibold bg-orange-50 text-[#e55a25] border border-orange-100">
                          {h.mezzType}
                        </span>
                      )}
                      <span className="text-gray-900">{h.name}</span>
                    </div>
                    <p className="text-xs text-gray-400">{h.assetClassRaw}</p>
                  </td>
                  <td className="px-4 py-2.5 whitespace-nowrap">
                    <UnderlyingCell h={h} onEdit={onEdit} />
                  </td>
                  <td className={cn(TD, "text-gray-700")}>{h.quantity ? won(h.quantity) : "-"}</td>
                  <td className={cn(TD, "text-gray-700")}>
                    {h.acquisitionAmount ? won(h.acquisitionAmount) : "-"}
                  </td>
                  <td className={cn(TD, "font-medium text-gray-900")}>{won(h.marketValue)}</td>
                  <td className={cn(TD, "text-gray-700")}>{pct(weight)}</td>
                </tr>
              ))}
            </tbody>
            {hits.length > 1 && (
              <tfoot>
                <tr className="border-t-2 border-gray-200 bg-gray-50 font-semibold text-gray-900">
                  <td className="px-4 py-3" colSpan={5}>
                    합계 {fundCount}개 펀드 · {hits.length}건
                  </td>
                  <td className={TD}>{won(total)}</td>
                  <td className="px-4 py-3" />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </div>
  );
}

/**
 * 기초자산 칸.
 *
 * EB 는 발행사와 교환대상이 다를 수 있다 (다솔1EB 는 다솔이 발행하지만 교환대상은
 * 에르코스 보통주). 자동으로 찾은 값은 발행사일 뿐이라 "교환대상 확인" 을 띄우고,
 * 눌러서 직접 지정하면 확인됨이 된다. CB·BW 는 발행사가 곧 기초자산이라 그대로 둔다.
 */
function UnderlyingCell({ h, onEdit }: { h: VfHoldingItem; onEdit?: (h: VfHoldingItem) => void }) {
  const editable = !!onEdit && !!h.code;
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      {h.underlyingName ? (
        <span className="text-gray-700">
          {h.underlyingName}
          {h.underlyingTicker ? (
            <span className="ml-1.5 text-xs text-gray-400 tabular-nums">{h.underlyingTicker}</span>
          ) : (
            <span className="ml-1.5 text-xs text-gray-300" title="종목코드를 확인하지 못했습니다">
              코드 미확인
            </span>
          )}
        </span>
      ) : (
        <span className="text-gray-300">-</span>
      )}

      {h.underlyingNeedsCheck && (
        <span
          className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-50 text-amber-700 border border-amber-100"
          title="EB 는 발행사와 교환대상이 다를 수 있습니다. 공시에서 교환대상을 확인한 뒤 지정해 주세요."
        >
          <AlertTriangle className="h-3 w-3" />
          교환대상 확인
        </span>
      )}
      {h.underlyingSource === "MANUAL" && (
        <span
          className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-green-50 text-green-700 border border-green-100"
          title="직접 지정한 기초자산입니다."
        >
          확인됨
        </span>
      )}
      {editable && (
        <button
          onClick={() => onEdit!(h)}
          className="p-0.5 rounded text-gray-300 hover:text-[#0A2A5E] hover:bg-gray-100"
          title="기초자산 직접 지정"
          aria-label={`${h.name} 기초자산 지정`}
        >
          <Pencil className="h-3 w-3" />
        </button>
      )}
    </span>
  );
}

// ─── 기초자산 직접 지정 ─────────────────────────────────────────────────────

function UnderlyingDialog({
  holding,
  onClose,
  onSaved,
}: {
  holding: VfHoldingItem;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [ticker, setTicker] = useState(holding.underlyingTicker ?? "");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(body: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/venture-funds/underlyings/manual", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isin: holding.code, ...body }),
      });
      const b = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(b.error ?? `실패 (HTTP ${res.status})`);
        return;
      }
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "네트워크 오류");
    } finally {
      setBusy(false);
    }
  }

  const input =
    "w-full h-9 px-3 text-sm border border-gray-300 rounded-lg focus:outline-none focus:border-[#0A2A5E] focus:ring-1 focus:ring-[#0A2A5E]";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="vf-ul-title"
    >
      <div className="w-full max-w-md bg-white rounded-xl shadow-xl">
        <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
          <h2 id="vf-ul-title" className="text-base font-semibold text-gray-900">
            기초자산 지정
          </h2>
          <button
            onClick={onClose}
            disabled={busy}
            className="p-1 rounded text-gray-400 hover:text-gray-700 hover:bg-gray-100"
            aria-label="닫기"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="text-sm">
            <p className="font-medium text-gray-900">{holding.name}</p>
            <p className="text-xs text-gray-400 mt-0.5">
              {[holding.code, holding.mezzType].filter(Boolean).join(" · ")}
            </p>
          </div>

          {holding.mezzType === "EB" && (
            <p className="rounded-lg bg-amber-50 border border-amber-100 px-3 py-2 text-xs text-amber-800">
              교환사채는 발행사와 교환대상이 다를 수 있습니다. 공시(주요사항보고서 —
              교환사채권발행결정)의 <b>교환대상</b> 항목을 확인한 뒤 그 회사를 넣어 주세요.
            </p>
          )}

          <label className="block">
            <span className="text-xs text-gray-500">종목코드 (숫자 6자리)</span>
            <input
              value={ticker}
              onChange={(e) => setTicker(e.target.value)}
              inputMode="numeric"
              placeholder="435570"
              className={cn(input, "mt-1 tabular-nums")}
            />
          </label>

          <label className="block">
            <span className="text-xs text-gray-500">또는 회사명 (정확한 상장명)</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="에르코스"
              className={cn(input, "mt-1")}
            />
          </label>

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </div>
          )}
        </div>

        <div className="px-5 py-4 border-t border-gray-100 flex items-center justify-between gap-2">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => send({ clear: true })}
            disabled={busy}
            className="text-gray-500"
          >
            지정 해제
          </Button>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={onClose} disabled={busy}>
              취소
            </Button>
            <Button
              size="sm"
              loading={busy}
              disabled={busy || (!ticker.trim() && !name.trim())}
              onClick={() =>
                send(
                  ticker.trim()
                    ? { ticker: ticker.trim() }
                    : { name: name.trim() },
                )
              }
            >
              저장
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── 펀드 요약 표 ───────────────────────────────────────────────────────────

function FundOverview({
  funds,
  summaries,
  selectedId,
  onSelect,
}: {
  funds: VfFundItem[];
  summaries: Map<string, FundSummary>;
  selectedId: string | null;
  onSelect: (f: VfFundItem) => void;
}) {
  const totals = useMemo(() => {
    let nav = 0;
    let contributedSum = 0;
    let contributedKnown = false;
    let contributedDerived = false;
    const byGroup: Record<ViewGroup, number> = { BOND: 0, STOCK: 0, OTHER: 0 };
    for (const f of funds) {
      const sum = summaries.get(f.id)!;
      nav += sum.base;
      const c = contributed(f);
      if (c.value !== null) {
        contributedSum += c.value;
        contributedKnown = true;
        if (c.derived) contributedDerived = true;
      }
      for (const g of VIEW_GROUPS) byGroup[g] += sum.byGroup[g].mv;
    }
    return {
      nav,
      byGroup,
      contributed: contributedKnown ? contributedSum : null,
      contributedDerived,
    };
  }, [funds, summaries]);

  const share = (v: number, base: number) => (base ? (v / base) * 100 : null);

  return (
    <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-gray-100 bg-gray-50 text-xs font-semibold text-gray-500">
              <th className="px-4 py-3 text-left whitespace-nowrap">펀드</th>
              <th className="px-4 py-3 text-left whitespace-nowrap">기준일</th>
              <th className="px-4 py-3 text-right whitespace-nowrap">출자원금</th>
              <th className="px-4 py-3 text-right whitespace-nowrap">순자산</th>
              <th className="px-4 py-3 text-right whitespace-nowrap">기준가</th>
              {VIEW_GROUPS.map((g) => (
                <th key={g} className="px-4 py-3 text-right whitespace-nowrap">
                  {VIEW_LABEL[g]}
                </th>
              ))}
              <th className="px-4 py-3 text-right whitespace-nowrap">채권 종목수</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-50">
            {funds.map((f) => {
              const sum = summaries.get(f.id)!;
              const active = f.id === selectedId;
              return (
                <tr
                  key={f.id}
                  onClick={() => onSelect(f)}
                  aria-selected={active}
                  className={cn(
                    "cursor-pointer transition-colors",
                    active ? "bg-blue-50/60" : "hover:bg-gray-50",
                  )}
                >
                  <td className="px-4 py-3 whitespace-nowrap">
                    <div className="flex items-center gap-2">
                      <span
                        className={cn(
                          "w-1 h-8 rounded-full",
                          active ? "bg-[#0A2A5E]" : "bg-transparent",
                        )}
                      />
                      <div>
                        <p className="font-medium text-gray-900">{f.name}</p>
                        <p className="text-xs text-gray-400">{f.manager ?? "운용사 미기재"}</p>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3 tabular-nums text-gray-700 whitespace-nowrap">
                    {fmtDate(f.baseDate)}
                  </td>
                  <ContributedCell fund={f} />
                  <td className="px-4 py-3 text-right tabular-nums font-medium text-gray-900 whitespace-nowrap">
                    {eok(sum.base)}
                    {f.nav === null && (
                      <span
                        className="ml-0.5 text-gray-400"
                        title="명세부에 순자산이 없어 평가금액 합계로 표시"
                      >
                        *
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums text-gray-700 whitespace-nowrap">
                    {f.navPerUnit === null ? "-" : fmtPrice(f.navPerUnit)}
                  </td>
                  {VIEW_GROUPS.map((g) => (
                    <ShareCell
                      key={g}
                      value={sum.byGroup[g].mv}
                      share={share(sum.byGroup[g].mv, sum.base)}
                    />
                  ))}
                  <td className="px-4 py-3 text-right tabular-nums text-gray-700 whitespace-nowrap">
                    {sum.byGroup.BOND.count}
                  </td>
                </tr>
              );
            })}
          </tbody>
          {funds.length > 1 && (
            <tfoot>
              <tr className="border-t border-gray-200 bg-gray-50 font-semibold">
                <td className="px-4 py-3 text-gray-700" colSpan={2}>
                  합계 {funds.length}개 펀드
                </td>
                <td className="px-4 py-3 text-right tabular-nums text-gray-900 whitespace-nowrap">
                  {totals.contributed === null ? (
                    <span className="text-gray-300">-</span>
                  ) : (
                    <>
                      {eok(totals.contributed)}
                      {totals.contributedDerived && (
                        <span
                          className="ml-0.5 font-normal text-gray-400"
                          title="일부 펀드는 명세부에 출자원금이 없어 순자산 ÷ 기준가로 역산한 값입니다"
                        >
                          *
                        </span>
                      )}
                    </>
                  )}
                </td>
                <td className="px-4 py-3 text-right tabular-nums text-gray-900 whitespace-nowrap">
                  {eok(totals.nav)}
                </td>
                <td className="px-4 py-3" />
                {VIEW_GROUPS.map((g) => (
                  <ShareCell
                    key={g}
                    value={totals.byGroup[g]}
                    share={share(totals.byGroup[g], totals.nav)}
                  />
                ))}
                <td className="px-4 py-3" />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}

/** 출자원금 칸. 역산한 값이면 별표로 구분한다. */
function ContributedCell({ fund }: { fund: VfFundItem }) {
  const { value, derived } = contributed(fund);
  return (
    <td className="px-4 py-3 text-right tabular-nums text-gray-900 whitespace-nowrap">
      {value === null ? (
        <span className="text-gray-300">-</span>
      ) : (
        <>
          {eok(value)}
          {derived && (
            <span
              className="ml-0.5 text-gray-400"
              title="명세부에 출자원금(설정액·좌수)이 없어 순자산 ÷ 기준가로 역산한 값입니다"
            >
              *
            </span>
          )}
        </>
      )}
    </td>
  );
}

function ShareCell({ value, share }: { value: number; share: number | null }) {
  return (
    <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap">
      {value === 0 ? (
        <span className="text-gray-300">-</span>
      ) : (
        <>
          <span className="text-gray-900">{eok(value)}</span>
          <span className="ml-1.5 text-xs text-gray-400">{pct(share)}</span>
        </>
      )}
    </td>
  );
}

// ─── 선택한 펀드 ────────────────────────────────────────────────────────────

function FundDetail({
  fund: st,
  summary,
  onEdit,
}: {
  fund: VfFundItem;
  summary: FundSummary;
  onEdit: (h: VfHoldingItem) => void;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(st.name);
  const [manager, setManager] = useState(st.manager ?? "");
  const [busy, setBusy] = useState(false);

  const invested = pnlOf(summary.invested.acq, summary.invested.mv);
  const bondShare = summary.base ? (summary.byGroup.BOND.mv / summary.base) * 100 : null;

  async function saveFund() {
    setBusy(true);
    try {
      const res = await fetch(`/api/venture-funds/${st.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, manager: manager.trim() || null }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(body.error ?? `저장 실패 (HTTP ${res.status})`);
        return;
      }
      setEditing(false);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function deleteFund() {
    if (!confirm(`"${st.name}" 펀드와 보유종목을 삭제할까요?`)) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/venture-funds/${st.id}`, { method: "DELETE" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        alert(body.error ?? `삭제 실패 (HTTP ${res.status})`);
        return;
      }
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        {editing ? (
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              aria-label="펀드명"
              className="h-9 px-3 text-sm border border-gray-300 rounded-lg w-64 focus:outline-none focus:border-[#0A2A5E] focus:ring-1 focus:ring-[#0A2A5E]"
            />
            <input
              value={manager}
              onChange={(e) => setManager(e.target.value)}
              placeholder="운용사"
              aria-label="운용사"
              className="h-9 px-3 text-sm border border-gray-300 rounded-lg w-40 focus:outline-none focus:border-[#0A2A5E] focus:ring-1 focus:ring-[#0A2A5E]"
            />
            <Button size="sm" onClick={saveFund} loading={busy} disabled={!name.trim()}>
              저장
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
              취소
            </Button>
          </div>
        ) : (
          <div>
            <h2 className="text-lg font-bold text-gray-900">{st.name}</h2>
            <p className="text-xs text-gray-500 mt-0.5">
              {[st.manager, `기준일 ${fmtDate(st.baseDate)}`, st.sourceFileName]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>
        )}
        {!editing && (
          <div className="flex items-center gap-1">
            <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
              <Pencil className="h-3.5 w-3.5" />
              펀드명 수정
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={deleteFund}
              disabled={busy}
              className="text-red-600 hover:bg-red-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              펀드 삭제
            </Button>
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Kpi
          label="순자산"
          value={eok(summary.base)}
          sub={
            st.nav === null
              ? "명세부에 순자산 없음 · 평가금액 합계"
              : st.navPerUnit === null
                ? undefined
                : `기준가 ${fmtPrice(st.navPerUnit)}`
          }
        />
        <Kpi
          label="보유금액 (취득원가)"
          value={eok(summary.invested.acq)}
          sub="채권 + 주식"
        />
        <Kpi
          label="평가금액"
          value={eok(summary.invested.mv)}
          sub={
            <span className={pnlColor(invested.pnl)}>
              {invested.pnl === null ? "-" : `${invested.pnl > 0 ? "+" : ""}${eok(invested.pnl)}`}{" "}
              ({signedPct(invested.rate)})
            </span>
          }
        />
        <Kpi
          label="채권 비중"
          value={pct(bondShare)}
          sub={`${summary.byGroup.BOND.count}종목 · ${eok(summary.byGroup.BOND.mv)}`}
        />
      </div>

      <HoldingsTable fund={st} summary={summary} onEdit={onEdit} />
    </div>
  );
}

function Kpi({ label, value, sub }: { label: string; value: string; sub?: React.ReactNode }) {
  return (
    <Card className="p-4">
      <p className="text-xs text-gray-500">{label}</p>
      <p className="mt-1 text-xl font-bold text-gray-900 tabular-nums">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-gray-500 tabular-nums">{sub}</p>}
    </Card>
  );
}

// ─── 보유종목 표 ────────────────────────────────────────────────────────────

const TD = "px-4 py-2.5 text-right tabular-nums whitespace-nowrap";

function HoldingsTable({
  fund: st,
  summary,
  onEdit,
}: {
  fund: VfFundItem;
  summary: FundSummary;
  onEdit: (h: VfHoldingItem) => void;
}) {
  const bonds = useMemo(
    () =>
      st.holdings
        .filter((h) => viewGroupOf(h.assetClass) === "BOND")
        .sort((a, b) => b.marketValue - a.marketValue),
    [st.holdings],
  );
  // 기타자산에 무엇이 묶였는지 — 명세부의 자산구분 원문을 그대로 나열한다.
  const otherKinds = useMemo(
    () =>
      Array.from(
        new Set(
          st.holdings
            .filter((h) => viewGroupOf(h.assetClass) === "OTHER")
            .map((h) => h.assetClassRaw),
        ),
      ).join(" · "),
    [st.holdings],
  );
  const weight = (v: number) => (summary.base ? (v / summary.base) * 100 : null);
  const gap = st.nav === null ? 0 : st.nav - summary.totalMv;
  const bond = summary.byGroup.BOND;
  const stock = summary.byGroup.STOCK;
  const other = summary.byGroup.OTHER;
  const bondPnl = pnlOf(bond.acq, bond.mv);
  const stockPnl = pnlOf(stock.acq, stock.mv);

  return (
    <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-gray-100 bg-gray-50 text-xs font-semibold text-gray-500">
              <th className="px-4 py-3 text-left whitespace-nowrap">종목</th>
              <th className="px-4 py-3 text-left whitespace-nowrap">기초자산</th>
              <th className="px-4 py-3 text-right whitespace-nowrap">액면</th>
              <th className="px-4 py-3 text-right whitespace-nowrap">단가</th>
              <th className="px-4 py-3 text-right whitespace-nowrap">보유금액</th>
              <th className="px-4 py-3 text-right whitespace-nowrap">평가금액</th>
              <th className="px-4 py-3 text-right whitespace-nowrap">평가손익</th>
              <th className="px-4 py-3 text-right whitespace-nowrap">수익률</th>
              <th className="px-4 py-3 text-right whitespace-nowrap">비중</th>
            </tr>
          </thead>

          {bonds.length > 0 && (
            <tbody className="divide-y divide-gray-50">
              <tr className="bg-gray-50/70 border-t border-gray-100 font-semibold text-gray-700">
                <td className="px-4 py-2 whitespace-nowrap" colSpan={4}>
                  채권
                  <span className="ml-1.5 text-xs font-normal text-gray-400">{bonds.length}</span>
                </td>
                <td className="px-4 py-2 text-right tabular-nums whitespace-nowrap">{won(bond.acq)}</td>
                <td className="px-4 py-2 text-right tabular-nums whitespace-nowrap">{won(bond.mv)}</td>
                <td className={cn("px-4 py-2 text-right tabular-nums whitespace-nowrap", pnlColor(bondPnl.pnl))}>
                  {signedWon(bondPnl.pnl)}
                </td>
                <td className={cn("px-4 py-2 text-right tabular-nums whitespace-nowrap", pnlColor(bondPnl.pnl))}>
                  {signedPct(bondPnl.rate)}
                </td>
                <td className="px-4 py-2 text-right tabular-nums whitespace-nowrap">
                  {pct(weight(bond.mv))}
                </td>
              </tr>
              {bonds.map((h) => (
                <BondRow key={h.id} h={h} weight={weight(h.marketValue)} onEdit={onEdit} />
              ))}
            </tbody>
          )}

          <tbody className="divide-y divide-gray-50 border-t border-gray-100">
            {stock.count > 0 && (
              <tr className="hover:bg-gray-50">
                <td className="px-4 py-3" colSpan={4}>
                  <span className="font-semibold text-gray-700">주식</span>
                  <span className="ml-1.5 text-xs text-gray-400">{stock.count}종목 합계</span>
                </td>
                <td className={cn(TD, "text-gray-700")}>{won(stock.acq)}</td>
                <td className={cn(TD, "font-medium text-gray-900")}>{won(stock.mv)}</td>
                <td className={cn(TD, pnlColor(stockPnl.pnl))}>{signedWon(stockPnl.pnl)}</td>
                <td className={cn(TD, pnlColor(stockPnl.pnl))}>{signedPct(stockPnl.rate)}</td>
                <td className={cn(TD, "text-gray-700")}>{pct(weight(stock.mv))}</td>
              </tr>
            )}
            {other.count > 0 && (
              <tr className="hover:bg-gray-50">
                <td className="px-4 py-3" colSpan={4}>
                  <span className="font-semibold text-gray-700">기타자산</span>
                  {otherKinds && (
                    <p className="text-xs text-gray-400 mt-0.5">{otherKinds}</p>
                  )}
                </td>
                <td className={cn(TD, "text-gray-400")}>-</td>
                <td className={cn(TD, "font-medium text-gray-900")}>{won(other.mv)}</td>
                <td className={cn(TD, "text-gray-400")}>-</td>
                <td className={cn(TD, "text-gray-400")}>-</td>
                <td className={cn(TD, "text-gray-700")}>{pct(weight(other.mv))}</td>
              </tr>
            )}
          </tbody>

          <tfoot className="border-t-2 border-gray-200">
            <tr className="font-semibold text-gray-900">
              <td className="px-4 py-3" colSpan={5}>
                평가금액 합계
              </td>
              <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap">
                {won(summary.totalMv)}
              </td>
              <td className="px-4 py-3" colSpan={2} />
              <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap">
                {pct(weight(summary.totalMv))}
              </td>
            </tr>
            {st.nav !== null && gap !== 0 && (
              <tr className="text-gray-500">
                <td className="px-4 py-2" colSpan={5}>
                  명세부에 없는 부채 등
                  <span className="ml-1.5 text-xs text-gray-400">(순자산 − 평가금액 합계)</span>
                </td>
                <td className="px-4 py-2 text-right tabular-nums whitespace-nowrap">{won(gap)}</td>
                <td className="px-4 py-2" colSpan={2} />
                <td className="px-4 py-2 text-right tabular-nums whitespace-nowrap">
                  {pct(weight(gap))}
                </td>
              </tr>
            )}
            {st.nav !== null && (
              <tr className="font-semibold text-gray-900 bg-gray-50">
                <td className="px-4 py-3" colSpan={5}>
                  순자산
                </td>
                <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap">{won(st.nav)}</td>
                <td className="px-4 py-3" colSpan={2} />
                <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap">100.0%</td>
              </tr>
            )}
          </tfoot>
        </table>
      </div>
    </div>
  );
}

function BondRow({
  h,
  weight,
  onEdit,
}: {
  h: VfHoldingItem;
  weight: number | null;
  onEdit: (h: VfHoldingItem) => void;
}) {
  const { pnl, rate } = pnlOf(h.acquisitionAmount, h.marketValue);
  const meta = [h.code, h.category, h.maturityDate && `만기 ${fmtDate(h.maturityDate)}`]
    .filter(Boolean)
    .join(" · ");

  return (
    <tr className="hover:bg-gray-50">
      <td className="px-4 py-2.5 min-w-[220px]">
        <div className="flex items-center gap-1.5">
          {h.mezzType && (
            <span className="inline-flex px-1.5 py-0.5 rounded text-[10px] font-semibold bg-orange-50 text-[#e55a25] border border-orange-100">
              {h.mezzType}
            </span>
          )}
          {h.positionId ? (
            <Link
              href={`/positions/${h.positionId}`}
              className="font-medium text-[#0A2A5E] hover:underline"
              title="보유 종목 상세 보기"
            >
              {h.name}
            </Link>
          ) : (
            <span className="font-medium text-gray-900">{h.name}</span>
          )}
        </div>
        {meta && <p className="text-xs text-gray-400 mt-0.5">{meta}</p>}
      </td>
      <td className="px-4 py-2.5 whitespace-nowrap">
        <UnderlyingCell h={h} onEdit={onEdit} />
      </td>
      <td className={cn(TD, "text-gray-700")}>{h.quantity ? won(h.quantity) : "-"}</td>
      <td className={cn(TD, "text-gray-700")}>{fmtPrice(h.price)}</td>
      <td className={cn(TD, "text-gray-700")}>
        {h.acquisitionAmount ? won(h.acquisitionAmount) : "-"}
      </td>
      <td className={cn(TD, "font-medium text-gray-900")}>{won(h.marketValue)}</td>
      <td className={cn(TD, pnlColor(pnl))}>{signedWon(pnl)}</td>
      <td className={cn(TD, pnlColor(pnl))}>{signedPct(rate)}</td>
      <td className={cn(TD, "text-gray-700")}>{pct(weight)}</td>
    </tr>
  );
}
