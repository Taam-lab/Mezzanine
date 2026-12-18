import { NextRequest, NextResponse } from "next/server";
import { runRiskCheck } from "@/lib/riskCheck";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * POST /api/positions/[id]/risk-check[?force=1]
 * 관리종목 요건 체크리스트를 다시 계산해 저장하고 결과를 돌려준다.
 * 시세·거래소 공시는 매번, 재무·감사의견은 새 정기보고서나 잠정실적·손익구조 변동·감사보고서
 * 제출 공시가 나왔을 때만 받는다. force=1 이면 재무도 다시 받는다.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const force = new URL(req.url).searchParams.get("force") === "1";
  try {
    const run = await runRiskCheck(params.id, { forceFinancial: force });
    return NextResponse.json(run);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return NextResponse.json({ error: message }, { status: message === "Not Found" ? 404 : 500 });
  }
}
