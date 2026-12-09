-- 코벤펀드 수익현황 (수익증권 좌수·기준가 기반 손익)
-- 여러 번 실행해도 안전하게 IF NOT EXISTS 로 쓴다.

CREATE TABLE IF NOT EXISTS "venture_investments" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "manager" TEXT,
    "manager_contact" TEXT,
    "unit_base" INTEGER NOT NULL DEFAULT 1000,
    "opening_nav_per_unit" DOUBLE PRECISION,
    "current_nav_per_unit" DOUBLE PRECISION,
    "current_nav_date" DATE,
    "memo" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- updated_at 은 Prisma 가 매번 넣어 주지만, 혹시 SQL 로 직접 넣을 때를 위해 기본값을 둔다.
    CONSTRAINT "venture_investments_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "venture_investments_name_key" ON "venture_investments"("name");

CREATE TABLE IF NOT EXISTS "venture_investment_txns" (
    "id" TEXT NOT NULL,
    "investment_id" TEXT NOT NULL,
    "txn_date" DATE NOT NULL,
    "type" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "units" DOUBLE PRECISION,
    "nav_per_unit" DOUBLE PRECISION,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "venture_investment_txns_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "venture_investment_txns_investment_id_txn_date_idx"
    ON "venture_investment_txns"("investment_id", "txn_date");

DO $$
BEGIN
    ALTER TABLE "venture_investment_txns"
        ADD CONSTRAINT "venture_investment_txns_investment_id_fkey"
        FOREIGN KEY ("investment_id") REFERENCES "venture_investments"("id")
        ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;
