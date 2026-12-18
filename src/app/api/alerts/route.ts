import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getDefaultUserId } from "@/lib/defaultUser";
import { sendTelegramAlert } from "@/lib/telegram";
import { getAlertList, countUnreadAlerts } from "@/lib/alertsQuery";
import { PRICE_ALERT_TYPES } from "@/lib/utils";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * DISCLOSURE 알림 노이즈 정리:
 *   - metadata:null → 이전 버전 (접수일 없음) — 사용자가 시각을 오독하므로 삭제
 *   - createdAt 3일 이상 지난 DISCLOSURE — 인박스는 실시간 트리거 용도, DART 에 원문 있음
 *
 * 매 요청마다 DELETE 를 돌리면 조회 hot path 에 불필요한 write 가 끼어 응답이 느려지므로
 * 프로세스당 10분에 한 번만 실행 (그 사이엔 no-op). 정확한 즉시성이 필요한 작업이 아님.
 */
let lastCleanupAt = 0;
const CLEANUP_INTERVAL_MS = 10 * 60 * 1000;

async function cleanupStaleDisclosures(): Promise<void> {
  if (Date.now() - lastCleanupAt < CLEANUP_INTERVAL_MS) return;
  lastCleanupAt = Date.now();
  try {
    const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    const stale = {
      alertType: "DISCLOSURE",
      OR: [{ metadata: null }, { createdAt: { lt: threeDaysAgo } }],
    };
    // alert_user_status → alerts FK 가 ON DELETE RESTRICT 라 읽음 상태 행이 붙은 알림은
    // 먼저 상태 행을 지워야 한다. 예전엔 alerts 만 지워서, "모두 읽음"을 한 번이라도
    // 누른 뒤로는 이 정리가 매번 FK 오류로(아래 catch 에서 조용히) 실패했다.
    await prisma.$transaction([
      prisma.alertUserStatus.deleteMany({ where: { alert: stale } }),
      prisma.alert.deleteMany({ where: stale }),
    ]);
  } catch {
    // ignore
  }
}

interface IncomingAlert {
  positionId?: string | null;
  alertType: string; // "DISCLOSURE" | "CONVERSION_PRICE_ADJUSTMENT" | ...
  severity: "CRITICAL" | "WARNING" | "INFO";
  title: string;
  body?: string | null;
  sourceUrl?: string | null;
  /** ISO 문자열. 있으면 Alert.metadata 에 JSON 으로 저장해 UI 가 접수/발생 시각 표시에 사용. */
  eventAt?: string | null;
  /** dedup 윈도우 (분). */
  dedupWithinMinutes?: number;
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const unreadOnly = searchParams.get("unreadOnly") === "true";
  const countOnly = searchParams.get("countOnly") === "true";
  const page = parseInt(searchParams.get("page") || "1");
  const limit = parseInt(searchParams.get("limit") || "20");

  // GET 진입 때에도 정리 — 단, 응답을 막지 않게 fire-and-forget (10분 스로틀).
  cleanupStaleDisclosures().catch(() => {});

  // 읽기 경로라 getDefaultUserId()(upsert) 를 거치지 않는다 — src/lib/alertsQuery.ts
  if (countOnly) {
    return NextResponse.json({ count: await countUnreadAlerts() });
  }
  return NextResponse.json(await getAlertList({ unreadOnly, page, limit }));
}

/**
 * POST /api/alerts { alerts: IncomingAlert[] }
 * 배치로 알림 인서트. Alert 모델에 unique constraint가 없어서 앱 레벨 dedup:
 *  - sourceUrl 있으면 sourceUrl 로만 판단 (재파싱 무한중복 방지)
 *  - 없으면 (positionId, alertType, title) + dedupWithinMinutes 윈도우
 */
export async function POST(req: NextRequest) {
  try {
    const { alerts } = (await req.json()) as { alerts: IncomingAlert[] };

    // 정리는 alerts 가 비어있어도 항상 실행 (classifier 가 필터해서 0개가 오는
    // 정상 경로에도 옛 알림 청소가 걸리도록).
    await cleanupStaleDisclosures();

    if (!Array.isArray(alerts) || alerts.length === 0) {
      return NextResponse.json({ created: 0 });
    }

    let created = 0;
    for (const a of alerts) {
      if (!a?.title || !a.alertType || !a.severity) continue;
      // 주가 급등락 알림은 받지 않는다 (utils.PRICE_ALERT_TYPES). 예전 JS 가 남은 화면이 보내도
      // 저장·텔레그램 발송 모두 하지 않는다.
      if (PRICE_ALERT_TYPES.includes(a.alertType)) continue;

      // dedup
      //   - sourceUrl 이 있으면 DB 의 @@unique([alertType, sourceUrl]) 가 막는다.
      //     앱에서 findFirst 로 먼저 확인하던 방식은 동시 요청 두 건이 모두
      //     "없음" 을 보고 둘 다 INSERT 하는 race 를 못 막았다 (탭 2개면 재현).
      //     아래 create 를 그대로 시도하고 P2002 가 나면 넘어간다.
      //   - sourceUrl 이 없는 타입은 제약을 걸 수 없으므로 시간창으로 검사한다.
      if (!a.sourceUrl && a.positionId) {
        const since = new Date(Date.now() - (a.dedupWithinMinutes ?? 60) * 60_000);
        const existing = await prisma.alert.findFirst({
          where: {
            positionId: a.positionId,
            alertType: a.alertType,
            severity: a.severity,
            createdAt: { gte: since },
          },
          select: { id: true },
        });
        if (existing) continue;

        // 2차 방어: 완전히 같은 문구가 48시간 안에 이미 나갔으면 스킵.
        const sameText = await prisma.alert.findFirst({
          where: {
            positionId: a.positionId,
            alertType: a.alertType,
            title: a.title,
            createdAt: { gte: new Date(Date.now() - 48 * 3600_000) },
          },
          select: { id: true },
        });
        if (sameText) continue;
      }

      try {
        await prisma.alert.create({
          data: {
            positionId: a.positionId ?? null,
            alertType: a.alertType,
            severity: a.severity,
            title: a.title,
            body: a.body ?? null,
            sourceUrl: a.sourceUrl ?? null,
            metadata: a.eventAt ? JSON.stringify({ eventAt: a.eventAt }) : null,
          },
        });
      } catch (e) {
        // P2002 = unique 위반 → 같은 공시가 이미 있음. 조용히 넘어간다.
        // (경쟁 요청이 먼저 넣었거나, 이전 스캔에서 이미 넣은 경우)
        if (
          e &&
          typeof e === "object" &&
          (e as { code?: string }).code === "P2002"
        ) {
          continue;
        }
        throw e;
      }
      created++;

      // 텔레그램 발송 (CRITICAL/WARNING 만). INSERT 가 성공한 건에 대해서만
      // 보내므로 중복 발송이 생기지 않는다. 실패는 무시 — 저장이 롤백되면 안 됨.
      if (a.severity === "CRITICAL" || a.severity === "WARNING") {
        sendTelegramAlert({
          title: a.title,
          body: a.body ?? null,
          severity: a.severity,
          sourceUrl: a.sourceUrl ?? null,
        }).catch(() => {});
      }
    }

    return NextResponse.json({ created });
  } catch (err) {
    console.error("[alerts POST]", err);
    const detail = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: detail.slice(0, 300) }, { status: 500 });
  }
}

/**
 * DELETE /api/alerts?id=xxx   → 단일 삭제
 * DELETE /api/alerts?all=true → 사용자 표시 알림 전체 삭제 (Alert + AlertUserStatus)
 */
export async function DELETE(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");
  const all = searchParams.get("all") === "true";
  try {
    if (all) {
      await prisma.$transaction([
        prisma.alertUserStatus.deleteMany({}),
        prisma.alert.deleteMany({}),
      ]);
      return NextResponse.json({ ok: true, mode: "all" });
    }
    if (!id) {
      return NextResponse.json({ error: "id 또는 all=true 필요" }, { status: 400 });
    }
    await prisma.$transaction([
      prisma.alertUserStatus.deleteMany({ where: { alertId: id } }),
      prisma.alert.delete({ where: { id } }),
    ]);
    return NextResponse.json({ ok: true, mode: "single" });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: detail.slice(0, 300) }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  const userId = await getDefaultUserId();
  const body = await req.json();
  const { alertId, action } = body;

  if (action === "read_all") {
    // 예전엔 상태가 없는 알림마다 create 를 하나씩 트랜잭션에 넣었다 — 알림 N 개면
    // 쿼리 N 개 (pgbouncer 모드에선 문장 수 × 왕복). createMany + skipDuplicates
    // (ON CONFLICT DO NOTHING) 한 문장으로 대체. 기존 상태 행은 updateMany 가 읽음 처리.
    const now = new Date();
    const allAlerts = await prisma.alert.findMany({ select: { id: true } });
    await prisma.$transaction([
      prisma.alertUserStatus.updateMany({
        where: { userId },
        data: { isRead: true, readAt: now },
      }),
      prisma.alertUserStatus.createMany({
        data: allAlerts.map((a) => ({ alertId: a.id, userId, isRead: true, readAt: now })),
        skipDuplicates: true,
      }),
    ]);
    return NextResponse.json({ ok: true });
  }

  await prisma.alertUserStatus.upsert({
    where: { alertId_userId: { alertId, userId } },
    create: { alertId, userId, isRead: action === "read", readAt: new Date() },
    update: { isRead: action === "read", readAt: new Date() },
  });

  return NextResponse.json({ ok: true });
}
