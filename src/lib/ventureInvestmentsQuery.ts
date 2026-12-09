import { prisma } from "@/lib/prisma";
import type { VfTxn, VfTxnType } from "@/lib/ventureInvestment";

/**
 * 코벤펀드 수익현황 화면 데이터.
 *
 * 금액은 DB 에서 BigInt 로 오므로 Number 로 바꿔 내보낸다 (원 단위라 2^53 안에서 안전하다).
 * 날짜도 RSC 페이로드에 Date 를 그대로 실을 수 없어 YYYY-MM-DD 문자열로 바꾼다.
 */

export interface VfiTxnItem extends VfTxn {
  id: string;
}

export interface VfiItem {
  id: string;
  name: string;
  manager: string | null;
  managerContact: string | null;
  unitBase: number;
  openingNavPerUnit: number | null;
  currentNavPerUnit: number | null;
  /** 현재 기준가의 일자 YYYY-MM-DD */
  currentNavDate: string | null;
  memo: string | null;
  sortOrder: number;
  txns: VfiTxnItem[];
}

const isoDate = (d: Date) => d.toISOString().slice(0, 10);

export async function getVentureInvestments(): Promise<VfiItem[]> {
  const rows = await prisma.ventureInvestment.findMany({
    include: { txns: { orderBy: [{ txnDate: "asc" }, { createdAt: "asc" }] } },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    manager: r.manager,
    managerContact: r.managerContact,
    unitBase: r.unitBase,
    openingNavPerUnit: r.openingNavPerUnit,
    currentNavPerUnit: r.currentNavPerUnit,
    currentNavDate: r.currentNavDate ? isoDate(r.currentNavDate) : null,
    memo: r.memo,
    sortOrder: r.sortOrder,
    txns: r.txns.map((t) => ({
      id: t.id,
      txnDate: isoDate(t.txnDate),
      type: t.type as VfTxnType,
      amount: Number(t.amount),
      units: t.units,
      navPerUnit: t.navPerUnit,
      note: t.note,
    })),
  }));
}
