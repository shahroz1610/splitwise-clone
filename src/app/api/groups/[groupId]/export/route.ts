import { csvDisposition, ledgerCsv } from "@/lib/csv";
import { query } from "@/lib/server/http";
import { loadLedger } from "@/lib/server/state";

/** Everything in the group as a spreadsheet. */
export const GET = query(async ({ group }) => {
  const { settings } = group;
  const csv = ledgerCsv({ settings, members: [...group.members.values()], ...(await loadLedger(group.id)) });
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": csvDisposition(`${settings.group_name} expenses`),
      "Cache-Control": "private, no-store",
    },
  });
});
