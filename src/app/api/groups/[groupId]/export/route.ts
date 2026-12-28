import { csvDisposition, ledgerCsv } from "@/lib/csv";
import { query } from "@/lib/server/http";
import { catchUp } from "@/lib/server/schedule";
import { loadCategories, loadLedger } from "@/lib/server/state";

/** Everything in the group as a spreadsheet. */
export const GET = query(async (viewer) => {
  await catchUp(viewer);
  const { group } = viewer;
  const { settings } = group;
  const [categories, ledger] = await Promise.all([loadCategories(group.id), loadLedger(group.id)]);
  const csv = ledgerCsv({ settings, members: [...group.members.values()], categories, ...ledger });
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": csvDisposition(`${settings.group_name} expenses`),
      "Cache-Control": "private, no-store",
    },
  });
});
