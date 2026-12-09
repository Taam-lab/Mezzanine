import { getVentureInvestments } from "@/lib/ventureInvestmentsQuery";
import { currentKstDate, currentKstYear } from "@/lib/ventureInvestment";
import { VentureTabs } from "./VentureTabs";
import VentureInvestmentsClient from "./VentureInvestmentsClient";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export default async function VentureInvestmentsPage() {
  const investments = await getVentureInvestments();
  return (
    <div className="space-y-5">
      <VentureTabs />
      <VentureInvestmentsClient
        investments={investments}
        year={currentKstYear()}
        today={currentKstDate()}
      />
    </div>
  );
}
