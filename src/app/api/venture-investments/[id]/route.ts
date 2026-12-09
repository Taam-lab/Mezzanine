import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * 펀드 한 건 수정 — 화면에서 직접 넣는 값들.
 * 연초 장부단가 / 현재 기준가 / 기준가 일자 / 운용사 담당자 / 펀드명 / 운용사 / 기준가 단위.
 */
const patchSchema = z.object({
  name: z.string().trim().min(1, "펀드명을 입력하세요.").max(150).optional(),
  manager: z.string().trim().max(100).nullable().optional(),
  managerContact: z.string().trim().max(100).nullable().optional(),
  unitBase: z.union([z.literal(1), z.literal(1000)]).optional(),
  openingNavPerUnit: z.number().positive().finite().nullable().optional(),
  currentNavPerUnit: z.number().positive().finite().nullable().optional(),
  currentNavDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "날짜 형식은 YYYY-MM-DD 여야 합니다.")
    .nullable()
    .optional(),
  memo: z.string().trim().max(500).nullable().optional(),
  sortOrder: z.number().int().min(0).max(9999).optional(),
});

const emptyToNull = (v: string | null | undefined) =>
  v === undefined ? undefined : v ? v : null;

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const parsed = patchSchema.safeParse(await req.json());
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return NextResponse.json(
        { error: `${issue.path.join(".") || "입력"}: ${issue.message}` },
        { status: 400 },
      );
    }
    const d = parsed.data;
    const row = await prisma.ventureInvestment.update({
      where: { id: params.id },
      data: {
        ...(d.name !== undefined ? { name: d.name } : {}),
        ...(d.manager !== undefined ? { manager: emptyToNull(d.manager) } : {}),
        ...(d.managerContact !== undefined
          ? { managerContact: emptyToNull(d.managerContact) }
          : {}),
        ...(d.unitBase !== undefined ? { unitBase: d.unitBase } : {}),
        ...(d.openingNavPerUnit !== undefined
          ? { openingNavPerUnit: d.openingNavPerUnit }
          : {}),
        ...(d.currentNavPerUnit !== undefined
          ? { currentNavPerUnit: d.currentNavPerUnit }
          : {}),
        ...(d.currentNavDate !== undefined
          ? { currentNavDate: d.currentNavDate ? new Date(`${d.currentNavDate}T00:00:00Z`) : null }
          : {}),
        ...(d.memo !== undefined ? { memo: emptyToNull(d.memo) } : {}),
        ...(d.sortOrder !== undefined ? { sortOrder: d.sortOrder } : {}),
      },
      select: { id: true },
    });
    return NextResponse.json(row);
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      if (err.code === "P2002") {
        return NextResponse.json({ error: "같은 이름의 펀드가 이미 있습니다." }, { status: 409 });
      }
      if (err.code === "P2025") {
        return NextResponse.json({ error: "Not Found" }, { status: 404 });
      }
    }
    console.error("[venture-investments PATCH]", err);
    const detail = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: `서버 오류가 발생했습니다: ${detail.slice(0, 300)}` },
      { status: 500 },
    );
  }
}

/** 펀드 삭제. 거래내역은 FK cascade 로 같이 지워진다. */
export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const { count } = await prisma.ventureInvestment.deleteMany({ where: { id: params.id } });
    if (count === 0) return NextResponse.json({ error: "Not Found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[venture-investments DELETE]", err);
    const detail = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: `서버 오류가 발생했습니다: ${detail.slice(0, 300)}` },
      { status: 500 },
    );
  }
}
