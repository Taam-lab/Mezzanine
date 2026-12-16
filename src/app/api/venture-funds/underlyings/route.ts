import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { extractUnderlyingName } from "@/lib/underlyingExtract";
import { pickHit, resolveHoldings } from "@/lib/underlyingResolve";
import { fetchCorpCodeIndex } from "@/lib/dartCorpCode";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * 명세부 보유종목의 기초자산 채우기.
 *
 * 이름 추출은 문자열 작업이라 매번 전부 다시 한다 (규칙을 고치면 바로 반영된다).
 * 종목코드는 네이버에 물어야 해서 한 번에 limit 개까지만 새로 조회하고, 남은 개수를
 * 돌려준다 — 화면이 끝날 때까지 다시 부른다. 한 요청이 길어져 타임아웃 나는 걸 막는다.
 */

const bodySchema = z.object({
  /** 이번 요청에서 네이버에 새로 물어볼 회사 수 */
  limit: z.number().int().min(1).max(200).default(40),
  /** 캐시를 무시하고 다시 조회 */
  force: z.boolean().default(false),
});

/**
 * 종목코드는 찾았는데 DART 기업고유번호가 비어 있는 기초자산을 채운다.
 * corpCode.xml 한 번이면 전부 들어 있다. 키가 없거나 받기 실패하면 0 을 돌려주고
 * 그냥 넘어간다 — 공시만 비는 것이지 다른 기능은 멀쩡하다.
 */
async function fillCorpCodes(): Promise<{ filled: number; reason: string }> {
  const apiKey = process.env.DART_API_KEY;
  if (!apiKey) return { filled: 0, reason: "DART_API_KEY 없음" };
  const need = await prisma.underlyingLookup.findMany({
    where: { ticker: { not: null }, corpCode: null },
    select: { key: true, ticker: true },
  });
  if (need.length === 0) return { filled: 0, reason: "채울 대상 없음 (이미 다 있음)" };

  const { map, reason } = await fetchCorpCodeIndex(apiKey);
  if (!map) return { filled: 0, reason };

  let filled = 0;
  let missed = 0;
  for (const row of need) {
    const hit = map.get(row.ticker as string);
    if (!hit) {
      missed += 1;
      continue;
    }
    await prisma.underlyingLookup.update({
      where: { key: row.key },
      data: { corpCode: hit.corpCode },
      select: { key: true },
    });
    filled += 1;
  }
  // 하나도 못 맞추면 양쪽 표본을 같이 보여 준다 — 어느 쪽 형식이 다른지 바로 보인다.
  const sample =
    filled === 0 && need.length > 0
      ? ` · 찾던 코드 ${need
          .slice(0, 3)
          .map((r) => r.ticker)
          .join(",")} / 목록 표본 ${[...map.keys()].slice(0, 3).join(",")}`
      : "";
  return {
    filled,
    reason: `${reason} · 대상 ${need.length}건 중 ${filled}건 반영${missed ? `, ${missed}건 목록에 없음` : ""}${sample}`,
  };
}

export async function POST(req: NextRequest) {
  try {
    const parsed = bodySchema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
    }
    const { limit, force } = parsed.data;

    if (force) await prisma.underlyingLookup.deleteMany({});

    const holdings = await prisma.ventureFundHolding.findMany({
      select: {
        id: true,
        name: true,
        assetClass: true,
        mezzType: true,
        code: true,
        underlyingName: true,
      },
    });

    // ── 1) 이름 추출 (네트워크 없음) ──────────────────────────────────────
    const extracted = new Map<string, string | null>(); // holdingId → 회사명
    for (const h of holdings) extracted.set(h.id, extractUnderlyingName(h.name, h.assetClass));

    // (아래 2)에서 상장명을 확인하면 그 이름으로 덮는다 — 상호가 바뀐 회사를 알아보게.
    const nameChanged = holdings.filter((h) => (extracted.get(h.id) ?? null) !== h.underlyingName);
    if (nameChanged.length > 0) {
      // 한 문장으로 몰아 쓴다 — 행마다 UPDATE 를 날리면 pgbouncer 왕복이 수백 번이 된다.
      await prisma.$executeRaw`
        UPDATE venture_fund_holdings AS h
           SET underlying_name = v.underlying_name
          FROM (VALUES ${Prisma.join(
            nameChanged.map(
              (h) => Prisma.sql`(${h.id}, ${extracted.get(h.id) ?? null}::text)`,
            ),
          )}) AS v(id, underlying_name)
         WHERE h.id = v.id`;
    }

    // ── 2) 종목코드 ────────────────────────────────────────────────────────
    // 채권종목번호(ISIN)에서 발행사 종목코드를 뽑는 쪽이 이름 매칭보다 정확하다.
    // 네이버는 이번 호출에서 limit 번까지만 묻는다.
    const refs = holdings.map((h) => ({
      isin: h.code,
      name: extracted.get(h.id) ?? null,
      mezzType: h.mezzType,
    }));
    const resolved = await resolveHoldings(refs, { networkLimit: limit, delayMs: 120 });
    const { looked, remaining, failed } = resolved;
    const names = [...new Set([...extracted.values()].filter((n): n is string => !!n))];

    // 아직 못 물어본 종목은 건드리지 않는다 — 다음 호출에서 채운다.
    // (결과가 없는 것까지 null 로 덮으면 이미 찾아 둔 종목코드가 지워진다.)
    const tickerUpdates: Array<{ id: string; ticker: string | null }> = [];
    const nameUpdates: Array<{ id: string; name: string }> = [];
    let ebUnconfirmed = 0;
    holdings.forEach((h, i) => {
      const hit = pickHit(refs[i], resolved);
      if (!hit) return;
      if (h.mezzType === "EB" && hit.ticker && !hit.confirmed) ebUnconfirmed += 1;
      tickerUpdates.push({ id: h.id, ticker: hit.ticker });
      // 상호가 바뀐 회사는 현재 상장명으로 바꿔 둔다 (에스지이20EB → SG).
      if (hit.listedName && hit.listedName !== extracted.get(h.id)) {
        nameUpdates.push({ id: h.id, name: hit.listedName });
      }
    });
    if (nameUpdates.length > 0) {
      await prisma.$executeRaw`
        UPDATE venture_fund_holdings AS h
           SET underlying_name = v.underlying_name
          FROM (VALUES ${Prisma.join(
            nameUpdates.map((u) => Prisma.sql`(${u.id}, ${u.name}::text)`),
          )}) AS v(id, underlying_name)
         WHERE h.id = v.id`;
    }
    if (tickerUpdates.length > 0) {
      await prisma.$executeRaw`
        UPDATE venture_fund_holdings AS h
           SET underlying_ticker = v.underlying_ticker
          FROM (VALUES ${Prisma.join(
            tickerUpdates.map((u) => Prisma.sql`(${u.id}, ${u.ticker}::text)`),
          )}) AS v(id, underlying_ticker)
         WHERE h.id = v.id
           AND h.underlying_ticker IS DISTINCT FROM v.underlying_ticker`;
    }

    // ── 3) DART 기업고유번호 ───────────────────────────────────────────────
    // 공시는 공식 API(corp_code 필요)로만 서버에서 안정적으로 가져올 수 있다.
    // 여기서 한 번 채워 두면 대시보드는 저장된 값만 읽으면 된다.
    const corpCode = await fillCorpCodes();

    const resolvedCompanies = new Set(
      tickerUpdates.filter((u) => u.ticker).map((u) => u.ticker),
    ).size;
    return NextResponse.json({
      holdings: holdings.length,
      /** 기초자산 이름을 뽑아낸 보유종목 수 */
      named: [...extracted.values()].filter(Boolean).length,
      /** 서로 다른 회사 수 */
      companies: names.length,
      /** 종목코드를 찾은 서로 다른 회사 수 */
      resolvedCompanies,
      /** 발행사 기준으로만 채워 둔 EB 수 — 교환대상 확인이 필요하다 */
      ebUnconfirmed,
      /** 이번에 DART 기업고유번호를 채운 회사 수 */
      corpCodeFilled: corpCode.filled,
      /** 0건이면 어디서 막혔는지 */
      corpCodeReason: corpCode.reason,
      /** 종목코드가 붙은 보유종목 수 */
      withTicker: tickerUpdates.filter((u) => u.ticker !== null).length,
      /** 이번에 네이버에 물어본 횟수 */
      looked,
      /** 아직 못 물어본 회사 수 — 0 이 될 때까지 다시 부르면 된다 */
      remaining,
      /** 조회가 실패해 다음에 다시 시도할 이름 */
      failed,
    });
  } catch (err) {
    console.error("[venture-funds underlyings POST]", err);
    const detail = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: `서버 오류가 발생했습니다: ${detail.slice(0, 300)}` },
      { status: 500 },
    );
  }
}
