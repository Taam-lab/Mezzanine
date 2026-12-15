-- 기초자산의 DART 기업고유번호(corp_code).
-- 공시는 공식 API(opendart)로만 서버에서 안정적으로 가져올 수 있는데 corp_code 가 필요하다.
-- 여러 번 실행해도 안전하다.

ALTER TABLE "underlying_lookups" ADD COLUMN IF NOT EXISTS "corp_code" TEXT;
