import { prisma } from "@/lib/prisma";

/**
 * 코벤펀드 명세부가 담고 있는 기초자산 종목 목록.
 *
 * 대시보드 맨 아래 "코벤펀드 보유종목 소식" 에서 이 종목들의 공시·뉴스를 가져온다.
 * 종목코드를 찾아 둔 것만 대상이다 (뉴스·공시 조회가 종목코드 기준).
 *
 * 평가금액이 큰 순으로 돌려준다 — 피드는 한 번에 훑을 수 있는 종목 수에 한계가
 * 있어서(라우트가 20개로 자름), 금액이 큰 종목부터 보는 게 맞다.
 */
export interface VfUnderlying {
  ticker: string;
  /** 현재 상장명 (명세부가 옛 상호로 적혀 있어도 찾은 이름으로 들어온다) */
  name: string;
  /** 이 종목을 담고 있는 펀드 이름 */
  funds: string[];
  /** 그 종목 보유분의 평가금액 합계 (여러 펀드·여러 회차 합산) */
  marketValue: number;
  /** 메자닌이면 CB | BW | EB, 주식이면 null */
  mezzTypes: string[];
  /**
   * DART 기업고유번호를 확보했는지.
   * 공시는 공식 API(corp_code 필요)로만 서버에서 안정적으로 가져올 수 있어서,
   * 이게 false 인 종목은 공시가 비어 보인다. 화면에서 그 이유를 알려 준다.
   */
  hasCorpCode: boolean;
}

export async function getVentureUnderlyings(limit = 20): Promise<VfUnderlying[]> {
  const corpCodes = await prisma.underlyingLookup
    .findMany({ where: { corpCode: { not: null } }, select: { ticker: true } })
    .catch(() => [] as { ticker: string | null }[]);
  const haveCorpCode = new Set(corpCodes.map((c) => c.ticker).filter(Boolean) as string[]);

  const rows = await prisma.ventureFundHolding.findMany({
    where: { underlyingTicker: { not: null } },
    select: {
      underlyingTicker: true,
      underlyingName: true,
      mezzType: true,
      marketValue: true,
      fund: { select: { name: true } },
    },
  });

  const byTicker = new Map<string, VfUnderlying>();
  for (const r of rows) {
    const ticker = r.underlyingTicker as string;
    if (!/^\d{6}$/.test(ticker)) continue;
    const cur = byTicker.get(ticker) ?? {
      ticker,
      name: r.underlyingName ?? ticker,
      funds: [],
      marketValue: 0,
      mezzTypes: [],
      hasCorpCode: haveCorpCode.has(ticker),
    };
    cur.marketValue += Number(r.marketValue);
    if (!cur.funds.includes(r.fund.name)) cur.funds.push(r.fund.name);
    if (r.mezzType && !cur.mezzTypes.includes(r.mezzType)) cur.mezzTypes.push(r.mezzType);
    byTicker.set(ticker, cur);
  }

  return Array.from(byTicker.values())
    .sort((a, b) => b.marketValue - a.marketValue)
    .slice(0, limit);
}
