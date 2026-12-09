/**
 * 코벤펀드 "수익내역" 거래장부(.xlsx) 파서.
 *
 * 명세부 파서(ventureFundParse.ts)와 마찬가지로 엑셀 읽기(SheetJS)와 분리된 순수 함수라
 * 브라우저 업로드 화면과 노드 스크립트가 같은 코드를 쓴다.
 *
 * 양식 — 펀드 하나가 여러 줄이고 마지막에 합계 줄이 붙는다:
 *
 *   구분 | 종목명 | 운용사 | 거래일 | 납입금액 | 회수금액 | 잔존금액 | 증감수량 | 잔존수량 | 기준가 | 내용
 *   보유 | OO펀드  | OO운용 | 2024-01-12 | 1,000,000,000 |        | …        | 1.0e9   | 1.0e9    | 1000  | 최초 투자
 *        |         |        | 2025-09-15 |               | 190,480,724 | …   | -176,331,856 | … | 1080.24 | 매도
 *        |         |        | 합계       | 1,000,000,000 | 428,581,630 | …   |         |          | 수익 합계 | 38,118,700
 *
 * 종목명 칸이 채워진 줄에서 새 펀드가 시작되고, 거래일 칸이 "합계"면 그 펀드가 끝난다.
 * 합계 줄의 "수익 합계" 값은 저장하지 않고 검증용으로만 돌려준다 — 우리가 계산한
 * 실현손익과 어긋나면 원본 시트 쪽 수기 입력이 틀어진 것이므로 화면에서 알려 준다.
 */

import type { VfTxn, VfTxnType } from "./ventureInvestment";

export interface SheetRow {
  [index: number]: unknown;
}

export interface VfiSheetInput {
  sheetName: string;
  /** 시트의 셀 2차원 배열. 날짜 셀은 Date, 엑셀 일련번호, 문자열 중 아무거나 올 수 있다. */
  rows: unknown[][];
}

export interface ParsedInvestment {
  fundName: string;
  manager: string | null;
  txns: VfTxn[];
  /** 합계 줄에 적힌 "수익 합계". 검증용. 없으면 null. */
  sheetProfitTotal: number | null;
  /** 합계 줄의 납입금액 — 우리가 더한 투자원금과 대조한다. */
  sheetPrincipalTotal: number | null;
}

export interface ParseInvestmentsResult {
  investments: ParsedInvestment[];
  warnings: string[];
}

/** 헤더 이름 후보 — 운용사·담당자마다 띄어쓰기나 표현이 조금씩 다르다. */
const HEADERS: Record<string, string[]> = {
  name: ["종목명", "펀드명", "펀드"],
  manager: ["운용사", "자산운용사", "운용회사"],
  date: ["거래일", "일자", "거래일자"],
  paid: ["납입금액", "납입", "매수금액"],
  received: ["회수금액", "회수", "매도금액"],
  unitsDelta: ["증감수량", "증감좌수", "수량증감"],
  nav: ["기준가", "기준가격", "단가"],
  note: ["내용", "비고", "구분내용"],
};

const norm = (v: unknown): string =>
  v === null || v === undefined ? "" : String(v).replace(/\s+/g, "").trim();

/** 숫자 셀. 쉼표가 섞인 문자열도 받는다. 빈 칸은 null. */
function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const cleaned = String(v).replace(/[,\s₩원]/g, "");
  if (!cleaned || cleaned === "-") return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

/**
 * 날짜 셀 → YYYY-MM-DD.
 * SheetJS 는 보통 엑셀 일련번호를 주고(1900-01-01 기준, 1900 윤년 버그 포함),
 * cellDates 옵션이면 Date 를 준다. 문자열도 받는다.
 */
export function parseCellDate(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    return new Date(v.getTime() - v.getTimezoneOffset() * 60_000)
      .toISOString()
      .slice(0, 10);
  }
  if (typeof v === "number" && Number.isFinite(v) && v > 0) {
    // 엑셀 일련번호: 1899-12-30 을 0 으로 보면 1900 윤년 버그까지 맞는다.
    const ms = Date.UTC(1899, 11, 30) + Math.round(v) * 86_400_000;
    return new Date(ms).toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  const m = s.match(/(\d{4})[.\-/\s]+(\d{1,2})[.\-/\s]+(\d{1,2})/);
  if (m) {
    const [, y, mo, d] = m;
    return `${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}`;
  }
  return null;
}

/** "최초 투자"/"추가 투자"/"매도"/"분배금입금" → 거래 유형. */
export function txnTypeFromNote(note: string): VfTxnType | null {
  const n = norm(note);
  if (!n) return null;
  if (n.includes("분배")) return "DISTRIBUTION";
  if (n.includes("매도") || n.includes("환매") || n.includes("상환")) return "REDEMPTION";
  if (n.includes("투자") || n.includes("납입") || n.includes("매수")) return "CONTRIBUTION";
  return null;
}

/** 헤더 줄을 찾아 열 번호를 매핑한다. 열 순서가 달라도 이름으로 찾는다. */
function findHeader(rows: unknown[][]): { rowIndex: number; col: Record<string, number> } | null {
  for (let r = 0; r < Math.min(rows.length, 20); r++) {
    const row = rows[r] ?? [];
    const col: Record<string, number> = {};
    for (let c = 0; c < row.length; c++) {
      const cell = norm(row[c]);
      if (!cell) continue;
      for (const [key, names] of Object.entries(HEADERS)) {
        if (col[key] === undefined && names.some((n) => cell === norm(n))) col[key] = c;
      }
    }
    // 종목명·거래일·납입금액이 다 있으면 이 줄을 헤더로 본다.
    if (col.name !== undefined && col.date !== undefined && col.paid !== undefined) {
      return { rowIndex: r, col };
    }
  }
  return null;
}

export function parseVentureInvestments(sheets: VfiSheetInput[]): ParseInvestmentsResult {
  const investments: ParsedInvestment[] = [];
  const warnings: string[] = [];

  for (const sheet of sheets) {
    const header = findHeader(sheet.rows);
    if (!header) {
      warnings.push(`[${sheet.sheetName}] 헤더(종목명/거래일/납입금액)를 찾지 못해 건너뜀`);
      continue;
    }
    const { col } = header;
    const at = (row: unknown[], key: string) =>
      col[key] === undefined ? null : (row[col[key]] ?? null);

    let current: ParsedInvestment | null = null;
    const flush = () => {
      if (current && current.txns.length > 0) investments.push(current);
      current = null;
    };

    for (let r = header.rowIndex + 1; r < sheet.rows.length; r++) {
      const row = sheet.rows[r] ?? [];
      const nameCell = norm(at(row, "name"));
      const dateCell = at(row, "date");
      const dateText = norm(dateCell);

      // 합계 줄 — 펀드 블록의 끝. 검증값만 챙기고 거래로는 넣지 않는다.
      if (dateText.includes("합계")) {
        if (current) {
          current.sheetPrincipalTotal = num(at(row, "paid"));
          // "수익 합계" 라벨이 기준가 칸에 있고 값은 그 오른쪽(내용 칸)에 있다.
          current.sheetProfitTotal = num(at(row, "note"));
        }
        flush();
        continue;
      }

      // 종목명이 있으면 새 펀드 블록 시작.
      if (nameCell) {
        flush();
        current = {
          fundName: String(at(row, "name")).trim(),
          manager: norm(at(row, "manager")) ? String(at(row, "manager")).trim() : null,
          txns: [],
          sheetProfitTotal: null,
          sheetPrincipalTotal: null,
        };
      }
      if (!current) continue;

      const txnDate = parseCellDate(dateCell);
      if (!txnDate) continue; // 빈 줄

      const noteText = at(row, "note") === null ? "" : String(at(row, "note"));
      const paid = num(at(row, "paid"));
      const received = num(at(row, "received"));
      let type = txnTypeFromNote(noteText);
      // 내용 칸이 비어 있으면 금액이 어느 쪽에 있는지로 판단한다.
      if (!type) type = paid && paid > 0 ? "CONTRIBUTION" : received && received > 0 ? "REDEMPTION" : null;
      if (!type) continue;

      const amount = type === "CONTRIBUTION" ? paid : received;
      if (amount === null || amount === 0) continue;

      current.txns.push({
        txnDate,
        type,
        amount: Math.abs(amount),
        units: num(at(row, "unitsDelta")),
        navPerUnit: num(at(row, "nav")),
        note: noteText.trim() || null,
      });
    }
    flush();
  }

  if (investments.length === 0) warnings.push("읽을 수 있는 펀드 블록이 없습니다.");
  return { investments, warnings };
}
