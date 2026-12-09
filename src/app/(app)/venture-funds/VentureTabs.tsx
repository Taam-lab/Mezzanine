"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

/**
 * 코벤펀드 화면의 두 축.
 *  - 수익현황(/venture-funds): 펀드에 넣은 내 돈의 손익 (수익증권 좌수·기준가)
 *  - 신탁재산명세부(/venture-funds/statements): 그 펀드가 담고 있는 자산
 */
const TABS = [
  { href: "/venture-funds", label: "수익현황", exact: true },
  { href: "/venture-funds/statements", label: "신탁재산명세부", exact: false },
];

export function VentureTabs() {
  const pathname = usePathname();

  return (
    <div className="flex items-center gap-1 border-b border-gray-200 -mb-px overflow-x-auto">
      {TABS.map((t) => {
        const active = t.exact ? pathname === t.href : pathname.startsWith(t.href);
        return (
          <Link
            key={t.href}
            href={t.href}
            className={cn(
              "px-4 py-2.5 text-sm whitespace-nowrap border-b-2 transition-colors",
              active
                ? "border-[#0A2A5E] text-[#0A2A5E] font-semibold"
                : "border-transparent text-gray-500 hover:text-gray-800",
            )}
          >
            {t.label}
          </Link>
        );
      })}
    </div>
  );
}
