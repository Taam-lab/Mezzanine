import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * 거래 한 건 추가 — 중간 매도, 분배금, 추가 납입.
 *
 * 좌수를 비워 두고 기준가만 넣으면 `금액 × unitBase / 기준가` 로 역산한다
 * (운용사 통지서에 금액과 기준가만 적혀 오는 경우가 많다).
 * 분배금은 좌수가 줄지 않으므로 좌수를 저장하지 않는다.
 */
const bodySchema = z.object({
  txnDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "날짜 형식은 YYYY-MM-DD 여야 합니다."),
  type: z.enum(["CONTRIBUTION", "REDEMPTION", "DISTRIBUTION"]),
  amount: z
    .number()
    .int("금액은 원 단위 정수로 넣어 주세요.")
    .positive("금액을 넣어 주세요.")
    .refine(Number.isSafeInteger, "금액 범위를 벗어났습니다."),
  units: z.number().finite().nullable().optional(),
  navPerUnit: z.number().positive().finite().nullable().optional(),
  note: z.string().trim().max(200).nullable().optional(),
});

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const parsed = bodySchema.safeParse(await req.json());
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return NextResponse.json(
        { error: `${issue.path.join(".") || "입력"}: ${issue.message}` },
        { status: 400 },
      );
    }
    const d = parsed.data;

    const inv = await prisma.ventureInvestment.findUnique({
      where: { id: params.id },
      select: { unitBase: true },
    });
    if (!inv) return NextResponse.json({ error: "Not Found" }, { status: 404 });

    let units: number | null = null;
    if (d.type !== "DISTRIBUTION") {
      const given = d.units ?? null;
      const derived =
        d.navPerUnit && d.navPerUnit > 0 ? (d.amount * inv.unitBase) / d.navPerUnit : null;
      const magnitude = given !== null ? Math.abs(given) : derived;
      if (magnitude === null) {
        return NextResponse.json(
          { error: "좌수 또는 기준가 중 하나는 넣어 주세요." },
          { status: 400 },
        );
      }
      // 부호는 유형이 정한다 — 화면에서 음수로 넣었든 양수로 넣었든 같은 결과가 되게.
      units = d.type === "REDEMPTION" ? -magnitude : magnitude;
    }

    const txn = await prisma.ventureInvestmentTxn.create({
      data: {
        investmentId: params.id,
        txnDate: new Date(`${d.txnDate}T00:00:00Z`),
        type: d.type,
        amount: BigInt(d.amount),
        units,
        navPerUnit: d.navPerUnit ?? null,
        note: d.note || null,
      },
      select: { id: true },
    });
    return NextResponse.json(txn, { status: 201 });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2003") {
      return NextResponse.json({ error: "Not Found" }, { status: 404 });
    }
    console.error("[venture-investments txns POST]", err);
    const detail = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: `서버 오류가 발생했습니다: ${detail.slice(0, 300)}` },
      { status: 500 },
    );
  }
}
