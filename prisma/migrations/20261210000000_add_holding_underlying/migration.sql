-- 코벤펀드 보유종목의 기초자산 (발행회사 이름 + 종목코드)
-- 여러 번 실행해도 안전하게 IF NOT EXISTS 로 쓴다.

ALTER TABLE "venture_fund_holdings" ADD COLUMN IF NOT EXISTS "underlying_name" TEXT;
ALTER TABLE "venture_fund_holdings" ADD COLUMN IF NOT EXISTS "underlying_ticker" TEXT;

-- 회사명 → 종목코드 캐시. 못 찾은 것도 source='NONE' 으로 남겨 매번 다시 조회하지 않는다.
CREATE TABLE IF NOT EXISTS "underlying_lookups" (
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "ticker" TEXT,
    "market" TEXT,
    "source" TEXT NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "underlying_lookups_pkey" PRIMARY KEY ("key")
);

CREATE INDEX IF NOT EXISTS "underlying_lookups_ticker_idx" ON "underlying_lookups"("ticker");
