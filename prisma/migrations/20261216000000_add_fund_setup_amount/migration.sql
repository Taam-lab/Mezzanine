-- 코벤펀드 출자원금·출자좌수 (명세부의 설정액·원본액·좌수)
-- 여러 번 실행해도 안전하다.

ALTER TABLE "venture_funds" ADD COLUMN IF NOT EXISTS "setup_amount" BIGINT;
ALTER TABLE "venture_funds" ADD COLUMN IF NOT EXISTS "units" DOUBLE PRECISION;
