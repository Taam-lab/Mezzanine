import { prisma } from "@/lib/prisma";
import type { VfAssetClass } from "@/lib/ventureFundParse";
import { normalizeCompanyName } from "@/lib/underlyingExtract";
import { isinKey } from "@/lib/underlyingResolve";

/**
 * 코벤펀드 화면 데이터. 펀드마다 가장 최근 명세부 한 장만 저장돼 있으므로
 * 펀드 목록 + 각 펀드의 보유종목을 한 번에 읽는다.
 * 금액은 원 단위라 Number 로 바꿔도 정밀도 문제가 없다 (2^53 ≈ 9천조).
 */

export interface VfHoldingItem {
  id: string;
  assetClass: VfAssetClass;
  assetClassRaw: string;
  category: string | null;
  mezzType: string | null;
  name: string;
  code: string | null;
  quantity: number | null;
  price: number | null;
  acquisitionAmount: number | null;
  bookAmount: number | null;
  marketValue: number;
  maturityDate: string | null;
  /** 기초자산 발행회사 — 종목명에서 회차·CB/BW/EB 를 떼어낸 것. */
  underlyingName: string | null;
  /** 그 회사의 종목코드. 확실할 때만 채운다. */
  underlyingTicker: string | null;
  /** 어떻게 찾았는지 — ISIN | POSITION | NAVER | MANUAL | NONE */
  underlyingSource: string | null;
  /**
   * EB 인데 교환대상을 사람이 확인하지 않은 상태.
   * EB 는 발행사와 교환대상이 다를 수 있어(다솔1EB → 에르코스) 자동으로 찾은 값은
   * 발행사일 뿐이다. 화면에서 확인하라고 표시한다.
   */
  underlyingNeedsCheck: boolean;
  /** 같은 채권종목번호로 "보유 종목"에 등록된 포지션이 있으면 그 id — 상세 화면으로 연결. */
  positionId: string | null;
}

export interface VfFundItem {
  id: string;
  name: string;
  manager: string | null;
  fundCode: string | null;
  /** 명세부 기준일 YYYY-MM-DD */
  baseDate: string;
  nav: number | null;
  navPerUnit: number | null;
  /** 출자원금 — 명세부에 설정액·원본액이 적혀 있을 때만. */
  setupAmount: number | null;
  /** 출자좌수 — 명세부에 좌수가 적혀 있을 때만. */
  units: number | null;
  sourceFileName: string | null;
  holdings: VfHoldingItem[];
}

const isoDate = (d: Date) => d.toISOString().slice(0, 10);
const toNum = (v: bigint | null) => (v === null ? null : Number(v));
const normCode = (s: string) => s.trim().toUpperCase();

export async function getVentureFunds(): Promise<VfFundItem[]> {
  const [funds, positions, lookups] = await prisma.$transaction([
    prisma.ventureFund.findMany({
      include: { holdings: { orderBy: { seq: "asc" } } },
      orderBy: { name: "asc" },
    }),
    prisma.position.findMany({
      where: { isActive: true },
      select: { id: true, bondCode: true, underlyingTicker: true },
    }),
    // 기초자산을 어떻게 찾았는지 — EB 확인 표시에 쓴다. 행이 적어 통째로 읽는다.
    prisma.underlyingLookup.findMany({ select: { key: true, source: true } }),
  ]);

  const positionByCode = new Map<string, string>();
  const positionByTicker = new Map<string, string>();
  for (const p of positions) {
    if (p.bondCode) positionByCode.set(normCode(p.bondCode), p.id);
    if (p.underlyingTicker && !positionByTicker.has(p.underlyingTicker)) {
      positionByTicker.set(p.underlyingTicker, p.id);
    }
  }

  const sourceByKey = new Map(lookups.map((l) => [l.key, l.source]));
  /** 그 보유종목의 기초자산을 어느 경로로 찾았는지 (지정값 → ISIN → 이름 순). */
  const sourceOf = (code: string | null, name: string | null): string | null => {
    if (code) {
      const s = sourceByKey.get(isinKey(code));
      if (s) return s;
    }
    if (name) return sourceByKey.get(normalizeCompanyName(name)) ?? null;
    return null;
  };

  const linkPosition = (code: string | null, ticker: string | null): string | null => {
    if (code) {
      const byCode = positionByCode.get(normCode(code));
      if (byCode) return byCode;
    }
    if (ticker) return positionByTicker.get(ticker) ?? null;
    return null;
  };

  return funds.map((f) => ({
    id: f.id,
    name: f.name,
    manager: f.manager,
    fundCode: f.fundCode,
    baseDate: isoDate(f.baseDate),
    nav: toNum(f.nav),
    navPerUnit: f.navPerUnit,
    setupAmount: toNum(f.setupAmount),
    units: f.units,
    sourceFileName: f.sourceFileName,
    holdings: f.holdings.map((h) => ({
      id: h.id,
      assetClass: h.assetClass as VfAssetClass,
      assetClassRaw: h.assetClassRaw,
      category: h.category,
      mezzType: h.mezzType,
      name: h.name,
      code: h.code,
      quantity: h.quantity,
      price: h.price,
      acquisitionAmount: toNum(h.acquisitionAmount),
      bookAmount: toNum(h.bookAmount),
      marketValue: Number(h.marketValue),
      maturityDate: h.maturityDate ? isoDate(h.maturityDate) : null,
      underlyingName: h.underlyingName,
      underlyingTicker: h.underlyingTicker,
      underlyingSource: sourceOf(h.code, h.underlyingName),
      underlyingNeedsCheck:
        h.mezzType === "EB" &&
        h.underlyingTicker !== null &&
        sourceOf(h.code, h.underlyingName) !== "MANUAL",
      // 채권종목번호로 먼저 맞춰 보고, 없으면 기초자산 종목코드로 맞춘다 —
      // 명세부의 채권번호가 비어 있어도 같은 회사의 보유 종목으로 이어진다.
      positionId: linkPosition(h.code, h.underlyingTicker),
    })),
  }));
}
