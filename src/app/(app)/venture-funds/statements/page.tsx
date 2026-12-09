import { getVentureFunds } from "@/lib/ventureFundsQuery";
import { VentureTabs } from "../VentureTabs";
import VentureFundsClient from "./VentureFundsClient";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export default async function VentureFundStatementsPage() {
  const funds = await getVentureFunds();
  return (
    <div className="space-y-5">
      <VentureTabs />
      <VentureFundsClient funds={funds} />
    </div>
  );
}
