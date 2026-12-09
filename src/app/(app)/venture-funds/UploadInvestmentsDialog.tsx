"use client";

import { useEffect, useState } from "react";
import { FileSpreadsheet, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import {
  parseVentureInvestments,
  type ParsedInvestment,
  type VfiSheetInput,
} from "@/lib/ventureInvestmentParse";
import { computeVfMetrics, inferUnitBase } from "@/lib/ventureInvestment";
import type { VfiItem } from "@/lib/ventureInvestmentsQuery";

interface Item {
  key: string;
  fileName: string;
  parsed: ParsedInvestment;
  name: string;
  manager: string;
  unitBase: number;
  include: boolean;
  /** 우리가 계산한 실현손익+분배금 */
  ourProfit: number;
  principal: number;
  remainingUnits: number;
}

const nf = new Intl.NumberFormat("ko-KR");
const won = (n: number | null) => (n === null ? "-" : nf.format(Math.round(n)));

export default function UploadInvestmentsDialog({
  investments,
  onClose,
  onSaved,
}: {
  investments: VfiItem[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [items, setItems] = useState<Item[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [parsing, setParsing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [replaceTxns, setReplaceTxns] = useState(true);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, saving]);

  async function addFiles(files: File[]) {
    if (files.length === 0) return;
    setParsing(true);
    const newItems: Item[] = [];
    const newErrors: string[] = [];
    try {
      // 엑셀 리더(SheetJS)는 업로드할 때만 받는다 — 페이지 첫 로드 번들에 넣지 않는다.
      const XLSX = await import("xlsx");
      for (const file of files) {
        if (!/\.xlsx?$/i.test(file.name)) {
          newErrors.push(`${file.name}: 엑셀 파일(.xlsx, .xls)만 읽을 수 있습니다.`);
          continue;
        }
        try {
          const wb = XLSX.read(await file.arrayBuffer(), { type: "array" });
          const sheets: VfiSheetInput[] = wb.SheetNames.map((name) => ({
            sheetName: name,
            rows: XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], {
              header: 1,
              raw: true,
              defval: null,
              blankrows: true,
            }),
          }));
          const res = parseVentureInvestments(sheets);
          for (const w of res.warnings) newErrors.push(`${file.name}: ${w}`);
          res.investments.forEach((p, i) => {
            const unitBase = inferUnitBase(p.txns);
            const m = computeVfMetrics(
              { unitBase, openingNavPerUnit: null, currentNavPerUnit: null, txns: p.txns },
              new Date().getFullYear(),
            );
            newItems.push({
              key: `${file.name}#${p.fundName}#${i}#${Date.now()}`,
              fileName: file.name,
              parsed: p,
              name: p.fundName,
              manager: p.manager ?? "",
              unitBase,
              include: true,
              ourProfit: m.cumulativeRealized + m.cumulativeDistribution,
              principal: m.principal,
              remainingUnits: m.remainingUnits,
            });
          });
        } catch (e) {
          newErrors.push(
            `${file.name}: 파일을 읽지 못했습니다 (${e instanceof Error ? e.message : String(e)})`,
          );
        }
      }
    } catch (e) {
      newErrors.push(`엑셀 리더를 불러오지 못했습니다: ${e instanceof Error ? e.message : e}`);
    } finally {
      setItems((prev) => [...prev, ...newItems]);
      setErrors((prev) => [...prev, ...newErrors]);
      setParsing(false);
    }
  }

  function update(key: string, patch: Partial<Item>) {
    setItems((prev) => prev.map((it) => (it.key === key ? { ...it, ...patch } : it)));
  }

  const included = items.filter((it) => it.include);
  const dupNames = (() => {
    const seen = new Map<string, number>();
    for (const it of included) seen.set(it.name.trim(), (seen.get(it.name.trim()) ?? 0) + 1);
    return new Set(
      Array.from(seen.entries())
        .filter(([, n]) => n > 1)
        .map(([k]) => k),
    );
  })();
  const existingOf = (name: string) => investments.find((i) => i.name === name);
  const canSave =
    included.length > 0 && included.every((it) => it.name.trim()) && dupNames.size === 0 && !saving;

  async function save() {
    setSaving(true);
    try {
      const res = await fetch("/api/venture-investments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          replaceTxns,
          investments: included.map((it) => ({
            name: it.name.trim(),
            manager: it.manager.trim() || null,
            unitBase: it.unitBase,
            txns: it.parsed.txns.map((t) => ({
              txnDate: t.txnDate,
              type: t.type,
              amount: Math.round(t.amount),
              units: t.units,
              navPerUnit: t.navPerUnit,
              note: t.note,
            })),
          })),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(body.error ?? `저장 실패 (HTTP ${res.status})`);
        return;
      }
      onSaved();
    } catch (e) {
      alert(e instanceof Error ? e.message : "네트워크 오류");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start md:items-center justify-center bg-black/40 p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="vfi-upload-title"
    >
      <div className="w-full max-w-5xl bg-white rounded-xl shadow-xl">
        <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
          <h2 id="vfi-upload-title" className="text-base font-semibold text-gray-900">
            코벤펀드 수익내역 업로드
          </h2>
          <button
            onClick={onClose}
            disabled={saving}
            className="p-1 rounded text-gray-400 hover:text-gray-700 hover:bg-gray-100"
            aria-label="닫기"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <label
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              addFiles(Array.from(e.dataTransfer.files));
            }}
            className={cn(
              "flex flex-col items-center justify-center gap-2 px-4 py-8 border-2 border-dashed rounded-xl cursor-pointer text-center transition-colors",
              dragOver ? "border-[#0A2A5E] bg-blue-50" : "border-gray-200 hover:bg-gray-50",
            )}
          >
            <FileSpreadsheet className="h-7 w-7 text-gray-400" />
            <span className="text-sm text-gray-700">
              {parsing
                ? "읽는 중..."
                : "수익내역 엑셀(.xlsx, .xls)을 끌어다 놓거나 눌러서 선택"}
            </span>
            <span className="text-xs text-gray-400">
              종목명 · 운용사 · 거래일 · 납입금액 · 회수금액 · 증감수량 · 기준가 · 내용 열이 있는
              양식을 읽습니다. 펀드마다 합계 줄까지가 한 블록입니다.
            </span>
            <input
              type="file"
              accept=".xlsx,.xls"
              multiple
              className="sr-only"
              onChange={(e) => {
                addFiles(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
          </label>

          {errors.length > 0 && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 space-y-1">
              {errors.map((e, i) => (
                <p key={i}>{e}</p>
              ))}
            </div>
          )}

          {items.length > 0 && (
            <>
              <div className="border border-gray-200 rounded-lg overflow-x-auto">
                <datalist id="vfi-names">
                  {investments.map((i) => (
                    <option key={i.id} value={i.name} />
                  ))}
                </datalist>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-gray-50 border-b border-gray-100 text-xs font-semibold text-gray-500">
                      <th className="px-3 py-2" />
                      <th className="px-3 py-2 text-left whitespace-nowrap">펀드명</th>
                      <th className="px-3 py-2 text-left whitespace-nowrap">운용사</th>
                      <th className="px-3 py-2 text-right whitespace-nowrap">거래</th>
                      <th className="px-3 py-2 text-right whitespace-nowrap">투자원금</th>
                      <th className="px-3 py-2 text-right whitespace-nowrap">잔여좌수</th>
                      <th className="px-3 py-2 text-right whitespace-nowrap">기준가 단위</th>
                      <th className="px-3 py-2 text-right whitespace-nowrap">
                        실현+분배
                        <br />
                        <span className="font-normal text-gray-400">(시트 수익합계 대조)</span>
                      </th>
                      <th className="px-3 py-2 text-left whitespace-nowrap">상태</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-50">
                    {items.map((it) => {
                      const name = it.name.trim();
                      const existing = existingOf(name);
                      const dup = it.include && dupNames.has(name);
                      const sheet = it.parsed.sheetProfitTotal;
                      const gap = sheet === null ? null : Math.round(it.ourProfit - sheet);
                      return (
                        <tr key={it.key} className={cn(!it.include && "opacity-50")}>
                          <td className="px-3 py-2">
                            <input
                              type="checkbox"
                              checked={it.include}
                              onChange={(e) => update(it.key, { include: e.target.checked })}
                              aria-label="저장 대상"
                              className="rounded accent-[#0A2A5E]"
                            />
                          </td>
                          <td className="px-3 py-2">
                            <input
                              value={it.name}
                              onChange={(e) => update(it.key, { name: e.target.value })}
                              list="vfi-names"
                              placeholder="펀드명 입력"
                              aria-label="펀드명"
                              className={cn(
                                "w-64 h-8 px-2 text-sm border rounded focus:outline-none focus:border-[#0A2A5E] focus:ring-1 focus:ring-[#0A2A5E]",
                                it.include && !name ? "border-red-400" : "border-gray-300",
                              )}
                            />
                          </td>
                          <td className="px-3 py-2">
                            <input
                              value={it.manager}
                              onChange={(e) => update(it.key, { manager: e.target.value })}
                              placeholder="(선택)"
                              aria-label="운용사"
                              className="w-32 h-8 px-2 text-sm border border-gray-300 rounded focus:outline-none focus:border-[#0A2A5E] focus:ring-1 focus:ring-[#0A2A5E]"
                            />
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums text-gray-700">
                            {it.parsed.txns.length}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums text-gray-900 whitespace-nowrap">
                            {won(it.principal)}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums text-gray-700 whitespace-nowrap">
                            {won(it.remainingUnits)}
                          </td>
                          <td className="px-3 py-2 text-right">
                            <select
                              value={it.unitBase}
                              onChange={(e) =>
                                update(it.key, { unitBase: Number(e.target.value) })
                              }
                              aria-label="기준가 단위"
                              className="h-8 px-1 text-sm border border-gray-300 rounded focus:outline-none focus:border-[#0A2A5E]"
                            >
                              <option value={1000}>1,000좌</option>
                              <option value={1}>1좌</option>
                            </select>
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">
                            <span className="text-gray-900">{won(it.ourProfit)}</span>
                            {gap !== null && Math.abs(gap) >= 1 && (
                              <span
                                className="block text-xs text-amber-600"
                                title="원본 시트의 수익 합계와 다릅니다. 시트 합계 줄이 갱신되지 않았거나 잔존금액 계산이 다른 경우입니다."
                              >
                                시트 {won(sheet)} (차 {won(gap)})
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap text-xs">
                            {dup ? (
                              <span className="text-red-600">같은 펀드 중복</span>
                            ) : !name ? (
                              <span className="text-red-600">펀드명 필요</span>
                            ) : existing ? (
                              <span className="text-amber-600">
                                {replaceTxns
                                  ? `기존 거래 ${existing.txns.length}건 교체`
                                  : "새 거래만 추가"}
                              </span>
                            ) : (
                              <span className="text-[#0A2A5E] font-medium">새 펀드</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <label className="flex items-center gap-2 text-sm text-gray-700">
                <input
                  type="checkbox"
                  checked={replaceTxns}
                  onChange={(e) => setReplaceTxns(e.target.checked)}
                  className="rounded accent-[#0A2A5E]"
                />
                이미 있는 펀드는 거래내역을 통째로 교체 (끄면 없는 거래만 더합니다)
              </label>
            </>
          )}
        </div>

        <div className="px-5 py-4 border-t border-gray-100 flex items-center justify-between gap-3">
          <p className="text-xs text-gray-400">
            연초 장부단가 · 현재 기준가 · 운용사 담당자는 업로드가 덮지 않습니다.
          </p>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={onClose} disabled={saving}>
              취소
            </Button>
            <Button size="sm" onClick={save} disabled={!canSave} loading={saving}>
              {included.length > 0 ? `${included.length}개 펀드 저장` : "저장"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
