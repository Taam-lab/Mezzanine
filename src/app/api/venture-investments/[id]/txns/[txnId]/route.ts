import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** 거래 한 건 삭제 (잘못 넣은 매도·분배금 정리). */
export async function DELETE(
  _req: NextRequest,
  { params }: { params: { id: string; txnId: string } },
) {
  try {
    const { count } = await prisma.ventureInvestmentTxn.deleteMany({
      where: { id: params.txnId, investmentId: params.id },
    });
    if (count === 0) return NextResponse.json({ error: "Not Found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[venture-investments txns DELETE]", err);
    const detail = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: `서버 오류가 발생했습니다: ${detail.slice(0, 300)}` },
      { status: 500 },
    );
  }
}
