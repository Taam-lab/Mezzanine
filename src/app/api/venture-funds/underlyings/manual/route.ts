import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { isinKey, lookupNaverByCode, searchNaverTicker } from "@/lib/underlyingResolve";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * 기초자산 직접 지정.
 *
 * EB 는 발행사와 교환대상이 다를 수 있다 (다솔1EB 는 다솔이 발행하지만 교환대상은
 * 에르코스 보통주). 자동으로 찾은 값은 발행사일 뿐이라, 공시에서 교환대상을 확인한
 * 뒤 여기로 못박는다. 채권종목번호(ISIN) 단위라 같은 회사의 다른 회차에는 영향이 없다.
 *
 * 종목코드나 회사명 중 하나만 주면 된다 — 네이버에서 상장 종목인지 확인한 뒤 저장한다.
 * 종목코드를 비우면(clear) 지정이 풀리고 다시 자동 탐색 대상이 된다.
 */
const bodySchema = z.object({
  /** 명세부의 채권종목번호·주권코드 */
  isin: z.string().trim().min(6).max(20),
  ticker: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[0-9][0-9A-Z]{5}$/, "종목코드는 6자리입니다 (예: 435570, 0053F0).")
    .optional(),
  name: z.string().trim().min(1).max(100).optional(),
  clear: z.boolean().default(false),
});

export async function POST(req: NextRequest) {
  try {
    const parsed = bodySchema.safeParse(await req.json());
    if (!parsed.success) {
      const i = parsed.error.issues[0];
      return NextResponse.json(
        { error: `${i.path.join(".") || "입력"}: ${i.message}` },
        { status: 400 },
      );
    }
    const { isin, ticker, name, clear } = parsed.data;
    const key = isinKey(isin);

    if (clear) {
      await prisma.underlyingLookup.deleteMany({ where: { key } });
      await applyToHoldings(isin, null);
      return NextResponse.json({ cleared: true });
    }

    if (!ticker && !name) {
      return NextResponse.json({ error: "종목코드나 회사명을 넣어 주세요." }, { status: 400 });
    }

    let found: { ticker: string; market: string; name: string } | null = null;
    try {
      found = ticker ? await lookupNaverByCode(ticker) : await searchNaverTicker(name as string);
    } catch (e) {
      return NextResponse.json(
        { error: `종목 조회에 실패했습니다: ${e instanceof Error ? e.message : e}` },
        { status: 502 },
      );
    }
    if (!found) {
      return NextResponse.json(
        {
          error: ticker
            ? `종목코드 ${ticker} 인 국내 상장 종목을 찾지 못했습니다.`
            : `"${name}" 과 이름이 정확히 같은 국내 상장 종목을 찾지 못했습니다. 종목코드로 넣어 보세요.`,
        },
        { status: 404 },
      );
    }

    await prisma.underlyingLookup.upsert({
      where: { key },
      create: {
        key,
        name: found.name,
        ticker: found.ticker,
        market: found.market,
        source: "MANUAL",
      },
      update: { name: found.name, ticker: found.ticker, market: found.market, source: "MANUAL" },
      select: { key: true },
    });
    await applyToHoldings(isin, found.ticker, found.name);

    return NextResponse.json({ isin, ...found });
  } catch (err) {
    console.error("[venture-funds underlyings manual POST]", err);
    const detail = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: `서버 오류가 발생했습니다: ${detail.slice(0, 300)}` },
      { status: 500 },
    );
  }
}

/** 그 채권종목번호를 쓰는 보유종목에 바로 반영한다 (여러 펀드가 같은 회차를 들고 있을 수 있다). */
async function applyToHoldings(isin: string, ticker: string | null, name?: string) {
  await prisma.ventureFundHolding.updateMany({
    where: { code: isin },
    data: {
      underlyingTicker: ticker,
      ...(ticker && name ? { underlyingName: name } : {}),
    },
  });
}
