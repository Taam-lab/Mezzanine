import { prisma } from "@/lib/prisma";

/**
 * 보유종목 목록 조회 — API 라우트와 서버 컴포넌트가 같은 select 를 쓰도록 공유.
 *
 * 서버 컴포넌트에서 직접 호출하면 클라이언트가 /api/positions 로 한 번 더
 * 왕복할 필요가 없다 (JS 다운로드 -> 하이드레이션 -> fetch -> 람다 -> DB 대신
 * 서버 렌더 중에 DB 한 번).
 */

/** 클라이언트 컴포넌트로 넘길 수 있는 형태 (BigInt/Date 제거). */
export interface PositionListItem {
  id: string;
  bondCode: string | null;
  assetName: string;
  underlyingTicker: string;
  underlyingCompanyName: string;
  underlyingMarket: string;
  mezzanineType: string;
  investmentType: string;
  investmentAmount: string | null;
  /** 부분 Exit 한 원금 합계 (없으면 null). 잔여 원금 = investmentAmount − exitedAmount. */
  exitedAmount: string | null;
  issueDate: string | null;
  maturityDate: string | null;
  currentConversionPrice: number | null;
  putOptionStartDate: string | null;
  putOptionEndDate: string | null;
  putOptionSchedule: string | null;
  isActive: boolean;
  /**
   * 리스크 체크리스트(관리종목 요건) 마지막 점검 결과 요약. 점검한 적 없으면 null.
   * 점검은 종목 상세를 열 때 돈다 (riskCheck.ts) — 목록은 저장된 결과만 읽는다.
   * 대시보드처럼 읽지 않은 곳에서는 undefined.
   */
  risk?: RiskSummary | null;
}

export interface RiskSummary {
  /** 요건 충족(위험) 항목 checkId */
  critical: string[];
  /** 근접(주의) 항목 checkId */
  warning: string[];
  /** 마지막 점검 시각 (ISO) */
  checkedAt: string;
}

interface RiskSummaryRow {
  positionId: string;
  critical: string[];
  warning: string[];
  checkedAt: Date;
}

/**
 * 종목별 체크리스트 요약. 종목당 checkId 별 1행(새로 점검할 때 옛 행을 지운다)이라
 * 위험·주의 checkId 와 마지막 점검 시각만 SQL 에서 모은다. "_FIN" 은 재무 스냅샷 보관 행.
 *
 * 목록 select 에 riskCheckResults 관계를 넣으면 Prisma 가 행마다 JSON 을 만들어
 * 종목 100개에 +30ms 쯤 들었다. GROUP BY 한 번은 2ms 안팎.
 */
export function riskSummaryQuery(active = true) {
  return prisma.$queryRaw<RiskSummaryRow[]>`
    SELECT r.position_id AS "positionId",
           COALESCE(array_agg(DISTINCT r.check_id) FILTER (WHERE r.status = 'CRITICAL'), '{}') AS critical,
           COALESCE(array_agg(DISTINCT r.check_id) FILTER (WHERE r.status = 'WARNING'), '{}') AS warning,
           max(r.checked_at) AS "checkedAt"
      FROM risk_check_results r
      JOIN positions p ON p.id = r.position_id AND p.is_active = ${active}
     WHERE r.check_id <> '_FIN'
     GROUP BY r.position_id`;
}

const LIST_SELECT = {
  id: true,
  bondCode: true,
  assetName: true,
  underlyingTicker: true,
  underlyingCompanyName: true,
  underlyingMarket: true,
  mezzanineType: true,
  investmentType: true,
  investmentAmount: true,
  issueDate: true,
  maturityDate: true,
  currentConversionPrice: true,
  putOptionStartDate: true,
  putOptionEndDate: true,
  putOptionSchedule: true,
  isActive: true,
  exits: { select: { principalAmount: true } },
} as const;

type PositionListRow = Awaited<ReturnType<typeof positionListQuery>>[number];

/** 배치($transaction)에 넣을 수 있도록 Prisma 쿼리 자체를 돌려준다. */
export function positionListQuery(active = true) {
  return prisma.position.findMany({
    where: { isActive: active },
    select: LIST_SELECT,
    orderBy: { createdAt: "desc" },
  });
}

/**
 * RSC 페이로드에는 BigInt 를 담을 수 없고 Date 는 직렬화 왕복에서 형태가 흔들리므로
 * 서버에서 문자열로 확정해 넘긴다. (JSON API 응답과 동일한 모양이 되어
 * 클라이언트 쪽 파싱 로직을 그대로 쓸 수 있다.)
 */
export function toPositionListItems(rows: PositionListRow[], risks?: RiskSummaryRow[]): PositionListItem[] {
  const riskOf = risks ? new Map(risks.map((r) => [r.positionId, r])) : null;
  return rows.map(({ exits, ...p }) => ({
    ...p,
    ...(riskOf
      ? {
          risk: (() => {
            const r = riskOf.get(p.id);
            return r ? { critical: r.critical, warning: r.warning, checkedAt: r.checkedAt.toISOString() } : null;
          })(),
        }
      : {}),
    investmentAmount: p.investmentAmount === null ? null : p.investmentAmount.toString(),
    exitedAmount:
      exits.length === 0
        ? null
        : exits.reduce((sum, e) => sum + e.principalAmount, BigInt(0)).toString(),
    issueDate: p.issueDate ? p.issueDate.toISOString() : null,
    maturityDate: p.maturityDate ? p.maturityDate.toISOString() : null,
    putOptionStartDate: p.putOptionStartDate ? p.putOptionStartDate.toISOString() : null,
    putOptionEndDate: p.putOptionEndDate ? p.putOptionEndDate.toISOString() : null,
  }));
}

export async function getPositionList(active = true): Promise<PositionListItem[]> {
  // 배치 트랜잭션 하나로 — pgbouncer 래핑을 한 번만 탄다 (positionDetailQuery.ts 참고)
  const [rows, risks] = await prisma.$transaction([positionListQuery(active), riskSummaryQuery(active)]);
  return toPositionListItems(rows, risks);
}
