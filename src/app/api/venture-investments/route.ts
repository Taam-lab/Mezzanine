import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * 코벤펀드 수익내역(거래장부) 저장.
 *
 * 엑셀 파싱은 브라우저에서 끝내고(src/lib/ventureInvestmentParse.ts) 여기에는 결과 JSON 만
 * 온다 — 미리보기에서 펀드명·운용사를 고친 뒤 저장하기 때문이다.
 *
 * replaceTxns=true 면 그 펀드의 거래내역을 통째로 갈아끼운다 (수익내역 파일을 다시 올린 경우).
 * false 면 같은 거래일·유형·금액이 이미 있는 거래는 건너뛰고 새 것만 더한다.
 * 연초 장부단가·현재 단가·담당자는 화면에서 직접 넣는 값이라 업로드가 덮지 않는다.
 */

const money = z
  .number()
  .int()
  .nonnegative()
  .refine(Number.isSafeInteger, "금액 범위를 벗어났습니다.");
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "날짜 형식은 YYYY-MM-DD 여야 합니다.");

const txnSchema = z.object({
  txnDate: isoDate,
  type: z.enum(["CONTRIBUTION", "REDEMPTION", "DISTRIBUTION"]),
  amount: money,
  units: z.number().finite().nullable(),
  navPerUnit: z.number().finite().nullable(),
  note: z.string().max(200).nullable(),
});

const investmentSchema = z.object({
  name: z.string().trim().min(1, "펀드명을 입력하세요.").max(150),
  manager: z.string().trim().max(100).nullable(),
  unitBase: z.union([z.literal(1), z.literal(1000)]),
  txns: z.array(txnSchema).min(1, "거래내역이 없습니다.").max(500),
});

const bodySchema = z.object({
  investments: z.array(investmentSchema).min(1).max(100),
  replaceTxns: z.boolean().default(true),
});

const dateOnly = (s: string) => new Date(`${s}T00:00:00Z`);
const txnKey = (t: { txnDate: string; type: string; amount: number }) =>
  `${t.txnDate}|${t.type}|${t.amount}`;

export async function POST(req: NextRequest) {
  try {
    const parsed = bodySchema.safeParse(await req.json());
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return NextResponse.json(
        { error: `${issue.path.join(".")}: ${issue.message}` },
        { status: 400 },
      );
    }
    const { investments, replaceTxns } = parsed.data;

    const names = investments.map((i) => i.name);
    if (new Set(names).size !== names.length) {
      return NextResponse.json(
        { error: "같은 펀드가 두 번 들어 있습니다. 펀드명을 확인하세요." },
        { status: 400 },
      );
    }

    const saved: { name: string; txnCount: number; added: number }[] = [];

    for (const inv of investments) {
      const rows = inv.txns.map((t) => ({
        txnDate: dateOnly(t.txnDate),
        type: t.type,
        amount: BigInt(t.amount),
        units: t.units,
        navPerUnit: t.navPerUnit,
        note: t.note,
      }));

      if (replaceTxns) {
        await prisma.ventureInvestment.upsert({
          where: { name: inv.name },
          create: {
            name: inv.name,
            manager: inv.manager || null,
            unitBase: inv.unitBase,
            txns: { createMany: { data: rows } },
          },
          update: {
            // 운용사는 새 값이 있을 때만 덮는다. 단가·담당자는 화면에서 넣는 값이라 건드리지 않는다.
            ...(inv.manager ? { manager: inv.manager } : {}),
            unitBase: inv.unitBase,
            txns: { deleteMany: {}, createMany: { data: rows } },
          },
          select: { id: true },
        });
        saved.push({ name: inv.name, txnCount: rows.length, added: rows.length });
        continue;
      }

      // 이어붙이기: 이미 있는 거래는 건너뛴다.
      const existing = await prisma.ventureInvestment.findUnique({
        where: { name: inv.name },
        select: { id: true, txns: { select: { txnDate: true, type: true, amount: true } } },
      });
      if (!existing) {
        await prisma.ventureInvestment.create({
          data: {
            name: inv.name,
            manager: inv.manager || null,
            unitBase: inv.unitBase,
            txns: { createMany: { data: rows } },
          },
          select: { id: true },
        });
        saved.push({ name: inv.name, txnCount: rows.length, added: rows.length });
        continue;
      }
      const have = new Set(
        existing.txns.map((t) =>
          txnKey({
            txnDate: t.txnDate.toISOString().slice(0, 10),
            type: t.type,
            amount: Number(t.amount),
          }),
        ),
      );
      const fresh = inv.txns
        .filter((t) => !have.has(txnKey(t)))
        .map((t) => ({
          investmentId: existing.id,
          txnDate: dateOnly(t.txnDate),
          type: t.type,
          amount: BigInt(t.amount),
          units: t.units,
          navPerUnit: t.navPerUnit,
          note: t.note,
        }));
      if (fresh.length > 0) {
        await prisma.ventureInvestmentTxn.createMany({ data: fresh });
      }
      if (inv.manager) {
        await prisma.ventureInvestment.update({
          where: { id: existing.id },
          data: { manager: inv.manager, unitBase: inv.unitBase },
          select: { id: true },
        });
      }
      saved.push({
        name: inv.name,
        txnCount: existing.txns.length + fresh.length,
        added: fresh.length,
      });
    }

    return NextResponse.json({ saved }, { status: 201 });
  } catch (err) {
    console.error("[venture-investments POST]", err);
    const detail = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: `서버 오류가 발생했습니다: ${detail.slice(0, 300)}` },
      { status: 500 },
    );
  }
}
