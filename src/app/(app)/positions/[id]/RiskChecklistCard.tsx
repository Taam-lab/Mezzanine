"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, ChevronRight, ExternalLink, RefreshCw } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { RISK_CHECK_LABELS, cn, formatDateTime } from "@/lib/utils";
import type { RiskCheckValue } from "@/lib/delistingRules";
import type { RiskCheckRun } from "@/lib/riskCheck";

/**
 * 리스크 체크리스트 = 관리종목 지정 요건 점검.
 *
 * 화면을 열면 POST /api/positions/[id]/risk-check 로 다시 점검한다 (시세·거래소 공시는 매번,
 * 재무는 새 정기보고서·실적 공시가 나왔을 때만). 그동안은 DB 에 남은 지난 결과를 보여 준다.
 * 새로고침 버튼은 재무까지 다시 받는다 (force=1).
 * 보유종목 목록의 RISK 열은 이 결과를 읽는다 — 위험·주의가 바뀌었거나 지난 결과가 오래됐으면
 * router.refresh() 로 라우터 캐시를 비워서 목록으로 돌아갔을 때 새 숫자가 보이게 한다.
 */

interface Row {
  status: string;
  checkedAt: string;
  value: RiskCheckValue | null;
}

const STATUS: Record<string, { dot: string; text: string; label: string }> = {
  CRITICAL: { dot: "bg-red-500", text: "text-red-700 font-medium", label: "위험" },
  WARNING: { dot: "bg-yellow-400", text: "text-yellow-800", label: "주의" },
  NORMAL: { dot: "bg-green-500", text: "text-gray-700", label: "정상" },
  NA: { dot: "bg-gray-200", text: "text-gray-400", label: "해당 없음" },
  UNKNOWN: { dot: "border border-dashed border-gray-400 bg-white", text: "text-gray-500", label: "확인 불가" },
};

function parseValue(json: string | null): RiskCheckValue | null {
  if (!json) return null;
  try {
    const v = JSON.parse(json) as RiskCheckValue;
    return v && typeof v.summary === "string" ? v : null;
  } catch {
    return null;
  }
}

export default function RiskChecklistCard({
  positionId,
  initial,
}: {
  positionId: string;
  initial: Array<{ checkId: string; status: string; checkedAt: string; value: string | null }>;
}) {
  const [rows, setRows] = useState<Record<string, Row>>(() =>
    Object.fromEntries(initial.map((r) => [r.checkId, { status: r.status, checkedAt: r.checkedAt, value: parseValue(r.value) }])),
  );
  const [meta, setMeta] = useState<Pick<RiskCheckRun, "target" | "financialFetchedAt" | "errors"> | null>(null);
  const [running, setRunning] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const router = useRouter();

  /** 목록 RISK 열이 다르게 보일 변화인가 (위험·주의 항목, 또는 7일 넘은 결과의 갱신) */
  function listChanged(next: RiskCheckRun["results"]): boolean {
    const key = (rs: Array<{ checkId: string; status: string }>) =>
      rs
        .filter((r) => r.status === "CRITICAL" || r.status === "WARNING")
        .map((r) => `${r.checkId}:${r.status}`)
        .sort()
        .join(",");
    const last = initial.map((r) => r.checkedAt).sort().pop();
    return !last || Date.now() - new Date(last).getTime() > 7 * 86_400_000 || key(initial) !== key(next);
  }

  async function run(force: boolean) {
    setRunning(true);
    setFailure(null);
    try {
      const res = await fetch(`/api/positions/${positionId}/risk-check${force ? "?force=1" : ""}`, {
        method: "POST",
        cache: "no-store",
      });
      const body = (await res.json().catch(() => null)) as (RiskCheckRun & { error?: string }) | null;
      if (!res.ok || !body || body.error) throw new Error(body?.error ?? `HTTP ${res.status}`);
      setRows(Object.fromEntries(body.results.map((r) => [r.checkId, { status: r.status, checkedAt: r.checkedAt, value: r.value }])));
      setMeta({ target: body.target, financialFetchedAt: body.financialFetchedAt, errors: body.errors });
      if (listChanged(body.results)) router.refresh();
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  }

  useEffect(() => {
    run(false);
  }, [positionId]);

  const all = Object.values(rows);
  const critical = all.filter((r) => r.status === "CRITICAL").length;
  const warning = all.filter((r) => r.status === "WARNING").length;
  const checkedAt = all.map((r) => r.checkedAt).sort().pop() ?? null;
  const hasRows = all.length > 0;

  return (
    <Card>
      <CardHeader className="block">
        <div className="flex items-start justify-between gap-2">
          <div>
            <CardTitle>리스크 체크리스트</CardTitle>
            <p className="text-xs text-gray-500 mt-1">
              관리종목 지정 요건
              {meta?.target && (
                <>
                  {" · "}
                  {meta.target.name} ({meta.target.ticker}, {meta.target.market === "KOSDAQ" ? "코스닥" : "코스피"})
                </>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={() => run(true)}
            disabled={running}
            title="재무까지 다시 받아 점검"
            className="p-1.5 rounded-lg text-gray-500 hover:bg-gray-100 disabled:opacity-50"
          >
            <RefreshCw className={cn("h-4 w-4", running && "animate-spin")} />
          </button>
        </div>
        {hasRows && (
          <div className="flex gap-2 mt-2 text-xs">
            <span className={cn("px-2 py-0.5 rounded whitespace-nowrap", critical ? "bg-red-100 text-red-700" : "bg-gray-100 text-gray-500")}>
              위험 {critical}
            </span>
            <span className={cn("px-2 py-0.5 rounded whitespace-nowrap", warning ? "bg-yellow-100 text-yellow-800" : "bg-gray-100 text-gray-500")}>
              주의 {warning}
            </span>
            {running && <span className="text-gray-400 self-center">점검 중…</span>}
          </div>
        )}
      </CardHeader>
      <CardContent>
        {!hasRows && running && <p className="text-sm text-gray-400 py-6 text-center">공시·시세를 확인하는 중…</p>}
        {failure && (
          <p className="text-xs text-red-600 bg-red-50 rounded-lg px-2 py-1.5 mb-3">점검하지 못했습니다: {failure}</p>
        )}
        {hasRows &&
          ["재무", "시장", "거버넌스"].map((category) => (
            <div key={category} className="mb-4 last:mb-0">
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1">{category}</p>
              {Object.entries(RISK_CHECK_LABELS)
                .filter(([, v]) => v.category === category)
                .map(([id, { name }]) => {
                  const row = rows[id];
                  const st = STATUS[row?.status ?? ""] ?? STATUS.UNKNOWN;
                  const v = row?.value;
                  const expandable = Boolean(v && (v.details?.length || v.rule || v.sources?.length));
                  const isOpen = open[id];
                  return (
                    <div key={id} className="py-1.5 border-b border-gray-50 last:border-0">
                      <button
                        type="button"
                        className="w-full flex items-start gap-2 text-left"
                        onClick={() => expandable && setOpen((o) => ({ ...o, [id]: !o[id] }))}
                      >
                        <span className={cn("mt-1.5 h-2.5 w-2.5 rounded-full shrink-0", st.dot)} title={st.label} />
                        <span className="flex-1 min-w-0">
                          <span className="flex items-center gap-1">
                            <span className={cn("text-sm", st.text)}>{name}</span>
                            {row && row.status !== "NORMAL" && (
                              <span className="text-[10px] text-gray-400">{st.label}</span>
                            )}
                          </span>
                          <span className="block text-xs text-gray-500 mt-0.5 break-keep">
                            {v?.summary ?? (row ? "" : "아직 점검하지 않았습니다")}
                          </span>
                        </span>
                        {expandable &&
                          (isOpen ? (
                            <ChevronDown className="h-4 w-4 text-gray-400 mt-0.5 shrink-0" />
                          ) : (
                            <ChevronRight className="h-4 w-4 text-gray-400 mt-0.5 shrink-0" />
                          ))}
                      </button>
                      {expandable && isOpen && v && (
                        <div className="ml-[18px] mt-1.5 mb-1 space-y-1.5 text-xs">
                          {v.details?.length ? (
                            <ul className="space-y-0.5 text-gray-600">
                              {v.details.map((d, i) => (
                                <li key={i} className="break-keep">
                                  · {d}
                                </li>
                              ))}
                            </ul>
                          ) : null}
                          {v.rule && <p className="text-gray-500 bg-gray-50 rounded px-2 py-1 break-keep">기준: {v.rule}</p>}
                          {v.sources?.length ? (
                            <div className="flex flex-col gap-0.5">
                              {v.sources.map((s, i) => (
                                <a
                                  key={i}
                                  href={s.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 text-[#0A2A5E] hover:underline"
                                >
                                  <ExternalLink className="h-3 w-3 shrink-0" />
                                  <span className="truncate">{s.label}</span>
                                </a>
                              ))}
                            </div>
                          ) : null}
                          {v.asOf && <p className="text-gray-400">기준 시점: {v.asOf}</p>}
                        </div>
                      )}
                    </div>
                  );
                })}
            </div>
          ))}

        {meta?.errors.length ? (
          <details className="mt-3 text-xs text-amber-700">
            <summary className="cursor-pointer">일부 데이터를 받지 못했습니다 ({meta.errors.length})</summary>
            <ul className="mt-1 space-y-0.5 text-amber-700/90">
              {meta.errors.map((e, i) => (
                <li key={i} className="break-all">
                  · {e}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        <p className="text-xs text-gray-400 mt-3 leading-relaxed">
          마지막 점검: {checkedAt ? formatDateTime(checkedAt) : "아직 미점검"}
          {meta?.financialFetchedAt && <> · 재무 데이터: {formatDateTime(meta.financialFetchedAt)}</>}
          <br />
          공시·시세로 계산한 추정입니다. 거래소의 실제 지정 판단과 다를 수 있습니다.
        </p>
      </CardContent>
    </Card>
  );
}
