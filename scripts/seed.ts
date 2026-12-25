import { createClient } from "@supabase/supabase-js";
import { SQL } from "bun";
import { formatOriginal } from "../src/lib/currency";
import { formatMoney } from "../src/lib/money";
import { joinNames } from "../src/lib/names";
import { frequencyLabel } from "../src/lib/schedules";
import { computeSplits } from "../src/lib/splits";
import type { ExpenseKind, Frequency, SplitType } from "../src/lib/types";
import { authAdmin } from "./auth-admin";
import type { LocalStack } from "./local-stack";
import { receiptImage } from "./receipt-image";

/** Only ever used on the local stack, so it's fine for these to be public. */
export const PASSWORD = "splitwisely-local";
export const USERS = [
  { name: "Anna", email: "anna@example.com" },
  { name: "Ben", email: "ben@example.com" },
  // Made up, like everything here: there's no such bank. For trying out how Anna pays her with UPI.
  { name: "Carla", email: "carla@example.com", upiId: "carla@examplebank" },
];

interface SeedGroup {
  /** Fixed, so a second run can tell the group is already there. */
  id: string;
  name: string;
  currency: string;
  simplify: boolean;
  /** `user` links the person to one of USERS. */
  people: { name: string; user?: string; color: string; archived?: boolean }[];
  expenses: {
    /** "expense" if it isn't given. */
    kind?: ExpenseKind;
    daysAgo: number;
    description: string;
    category: string;
    cents: number;
    /** What it was in another currency, if one person paid it there. `cents` is what that comes to at this rate. */
    original?: { currency: string; amount: number; rate: string };
    /** One person, or what each of several paid. For income, who received it. */
    paidBy: string | Record<string, number>;
    split: SplitType;
    /** What was typed next to each person; ignored for "equal". */
    entries: Record<string, number>;
    notes?: string;
    comments?: { by: string; text: string }[];
    /** Fixed, for its photo of the receipt, if it has one. */
    photoId?: string;
  }[];
  /** Expenses that repeat, the first one some days from now. */
  schedules?: { inDays: number; frequency: Frequency; description: string; category: string; cents: number; paidBy: string; split: SplitType; entries: Record<string, number> }[];
  payments: {
    daysAgo: number;
    from: string;
    to: string;
    cents: number;
    note?: string;
    /** How much of it is for which expenses, by their description. */
    parts?: Record<string, number>;
  }[];
}

const GROUPS: SeedGroup[] = [
  {
    id: "5eed0000-0000-4000-8000-000000000001",
    name: "Flat 12",
    currency: "EUR",
    simplify: true,
    people: [
      { name: "Anna", user: "anna@example.com", color: "#6366f1" },
      { name: "Ben", user: "ben@example.com", color: "#f59e0b" },
      { name: "Dora", color: "#10b981" }, // hasn't joined yet
      { name: "Emil", color: "#ef4444", archived: true }, // moved out, all settled
    ],
    expenses: [
      { daysAgo: 62, description: "Internet setup", category: "utilities", cents: 6000, paidBy: "Anna", split: "equal", entries: { Anna: 0, Ben: 0, Emil: 0 } },
      { daysAgo: 33, description: "Rent", category: "rent", cents: 144000, paidBy: "Anna", split: "percent", entries: { Anna: 40, Ben: 35, Dora: 25 } },
      { daysAgo: 20, description: "Weekly shop", category: "groceries", cents: 8437, paidBy: "Ben", split: "equal", entries: { Anna: 0, Ben: 0, Dora: 0 } },
      { daysAgo: 9, description: "Electricity", category: "utilities", cents: 7250, paidBy: "Dora", split: "shares", entries: { Anna: 2, Ben: 1, Dora: 1 } },
      {
        daysAgo: 3,
        description: "Pizza night",
        category: "food",
        cents: 4180,
        paidBy: "Ben",
        split: "exact",
        entries: { Anna: 15.8, Ben: 14, Dora: 12 },
        notes: "Dora had the small one",
        comments: [
          { by: "Anna", text: "Was this with the drinks?" },
          { by: "Ben", text: "Yes, all in.\nNext time it's on you!" },
        ],
      },
      {
        daysAgo: 2,
        description: "Washing machine",
        category: "shopping",
        cents: 42900,
        paidBy: { Anna: 30000, Ben: 12900 },
        split: "equal",
        entries: { Anna: 0, Ben: 0, Dora: 0 },
        photoId: "5eed0000-0000-4000-8000-0000000000f1",
      },
    ],
    schedules: [
      { inDays: 9, frequency: "monthly", description: "Rent", category: "rent", cents: 144000, paidBy: "Anna", split: "percent", entries: { Anna: 40, Ben: 35, Dora: 25 } },
      { inDays: 4, frequency: "fortnightly", description: "Cleaner", category: "general", cents: 4500, paidBy: "Ben", split: "equal", entries: { Anna: 0, Ben: 0, Dora: 0 } },
    ],
    payments: [
      { daysAgo: 58, from: "Emil", to: "Anna", cents: 2000, note: "Internet", parts: { "Internet setup": 2000 } },
      { daysAgo: 30, from: "Ben", to: "Anna", cents: 40000, note: "Bank transfer", parts: { "Internet setup": 2000, Rent: 38000 } },
      { daysAgo: 1, from: "Dora", to: "Ben", cents: 1200, parts: { "Pizza night": 1200 } },
    ],
  },
  {
    id: "5eed0000-0000-4000-8000-000000000002",
    name: "Goa trip",
    currency: "INR",
    simplify: false,
    people: [
      { name: "Carla", user: "carla@example.com", color: "#ec4899" },
      { name: "Anna", user: "anna@example.com", color: "#6366f1" },
      { name: "Farid", color: "#0ea5e9" }, // hasn't joined yet
    ],
    expenses: [
      { daysAgo: 48, description: "Beach house", category: "travel", cents: 1850000, paidBy: "Carla", split: "equal", entries: { Carla: 0, Anna: 0, Farid: 0 } },
      { daysAgo: 47, description: "Scooters", category: "transport", cents: 240000, paidBy: "Anna", split: "shares", entries: { Carla: 1, Anna: 2 } },
      { daysAgo: 46, description: "Seafood dinner", category: "food", cents: 367500, paidBy: "Farid", split: "exact", entries: { Carla: 1200, Anna: 1175, Farid: 1300 } },
      {
        kind: "income",
        daysAgo: 41,
        description: "Beach house deposit",
        category: "travel",
        cents: 500000,
        paidBy: "Carla",
        split: "equal",
        entries: { Carla: 0, Anna: 0, Farid: 0 },
      },
      {
        daysAgo: 45,
        description: "Diving course",
        category: "entertainment",
        cents: 1002456,
        original: { currency: "USD", amount: 11900, rate: "84.24" },
        paidBy: "Anna",
        split: "equal",
        entries: { Anna: 0, Farid: 0 },
      },
    ],
    payments: [{ daysAgo: 40, from: "Anna", to: "Carla", cents: 300000, note: "UPI" }],
  },
];

/**
 * Add the demo users and groups. What's already there is left alone, including anything changed since.
 * Returns what was added.
 */
export async function seed(stack: LocalStack): Promise<string[]> {
  const added: string[] = [];
  const auth = authAdmin(stack);
  const sql = new SQL(stack.dbUrl, { max: 1 });
  try {
    for (const user of USERS) {
      if (await auth.createUser({ ...user, password: PASSWORD })) added.push(user.email);
    }
    const accounts: { id: string; email: string }[] = await sql`select id, email from auth.users where email in ${sql(USERS.map((u) => u.email))}`;
    const accountId = new Map(accounts.map((a) => [a.email, a.id]));
    for (const { email, upiId } of USERS) {
      if (upiId && added.includes(email)) await sql`insert into upi_ids (user_id, upi_id) values (${accountId.get(email)!}, ${upiId})`;
    }

    for (const group of GROUPS) {
      // All or nothing, so an interrupted run can simply be repeated.
      await sql.begin(async (tx) => {
        const inserted = await tx`
          insert into groups (id, name, currency, simplify_debts)
          values (${group.id}, ${group.name}, ${group.currency}, ${group.simplify})
          on conflict (id) do nothing returning id`;
        if (inserted.length === 0) return;
        await tx`select add_default_categories(${group.id})`;
        await addLedger(tx, group, accountId, stack);
        added.push(`"${group.name}"`);
      });
    }
  } finally {
    await sql.close();
  }
  return added;
}

async function addLedger(tx: SQL, group: SeedGroup, accountId: Map<string, string>, stack: LocalStack) {
  const ids = new Map<string, string>();
  for (const [i, person] of group.people.entries()) {
    const [row] = await tx`
      insert into members (group_id, name, color, archived, auth_user_id, email, created_at)
      values (${group.id}, ${person.name}, ${person.color}, ${person.archived ?? false}, ${person.user ? accountId.get(person.user)! : null},
              ${person.user ?? null}, now() - interval '90 days' + ${i} * interval '1 minute')
      returning id`;
    ids.set(person.name, row.id);
  }

  // The same split code as the app, so the seeded shares are what it would have saved.
  function splitOf(e: Pick<SeedGroup["expenses"][number], "cents" | "split" | "entries" | "description">) {
    const entries = Object.entries(e.entries).map(([name, value]) => ({ member_id: ids.get(name)!, value }));
    const split = computeSplits(e.cents, e.split, entries);
    if (!split.ok) throw new Error(`Seed expense "${e.description}": ${split.error}`);
    return split.shares;
  }

  const expenseIds = new Map<string, string>();
  for (const e of group.expenses) {
    const shares = splitOf(e);
    const paid = Object.entries(typeof e.paidBy === "string" ? { [e.paidBy]: e.cents } : e.paidBy);
    const payers = paid.map(([name, paid_cents]) => ({ member_id: ids.get(name)!, paid_cents, original_amount: e.original?.amount }));
    const original = e.original && JSON.stringify({ ...e.original, to: group.currency });
    const amount = formatMoney(e.cents, group.currency) + (e.original ? ` (${formatOriginal(e.original)})` : "");
    const payerNames = paid.map(([name]) => name);
    const [{ id }] = await tx`
      select save_expense(${group.id}, null, ${e.kind ?? "expense"}, ${e.description}, ${e.cents}, ${JSON.stringify(payers)}::text::jsonb, ${e.category}, ${e.split},
        current_date - ${e.daysAgo}::int, ${e.notes ?? null}, ${JSON.stringify(shares)}::text::jsonb,
        'expense_added', ${`Added ${e.kind === "income" ? "money back " : ""}“${e.description}” — ${amount} ${e.kind === "income" ? "received" : "paid"} by ${joinNames(payerNames)}`}, ${payerNames[0]}, ${e.cents}, p_original => ${original ?? null}::text::jsonb) as id`;
    expenseIds.set(e.description, id);
    if (e.photoId) {
      // The file first, as the app does it: see src/lib/server/photo.ts.
      const files = createClient(stack.apiUrl, stack.serviceRoleKey).storage.from("receipts");
      const { error } = await files.upload(`${group.id}/${id}/${e.photoId}`, receiptImage(), { contentType: "image/png" });
      if (error) throw error;
      await tx`insert into receipt_photos (id, group_id, expense_id, slot, file, content_type) values (${e.photoId}, ${group.id}, ${id}, 1, ${e.photoId}, 'image/png')`;
    }
    for (const [i, c] of (e.comments ?? []).entries()) {
      await tx`
        insert into comments (group_id, expense_id, member_id, body, created_at)
        values (${group.id}, ${id}, ${ids.get(c.by)!}, ${c.text}, now() - ${e.daysAgo} * interval '1 day' + ${i} * interval '1 minute')`;
    }
  }
  for (const s of group.schedules ?? []) {
    const payers = [{ member_id: ids.get(s.paidBy)!, paid_cents: s.cents }];
    await tx`
      select save_schedule(${group.id}, null, 'expense', ${s.description}, ${s.cents}, ${JSON.stringify(payers)}::text::jsonb, ${s.category}, ${s.split}, null,
        ${JSON.stringify(splitOf(s))}::text::jsonb, ${s.frequency}, current_date + ${s.inDays}::int, null, 'Europe/Berlin', ${s.paidBy},
        ${`Added the repeating “${s.description}” — ${formatMoney(s.cents, group.currency)}, ${frequencyLabel(s.frequency).toLowerCase()}`})`;
  }
  for (const p of group.payments) {
    const [{ id }] = await tx`
      insert into payments (group_id, from_member, to_member, amount_cents, payment_date, note)
      values (${group.id}, ${ids.get(p.from)!}, ${ids.get(p.to)!}, ${p.cents}, current_date - ${p.daysAgo}::int, ${p.note ?? null}) returning id`;
    for (const [description, cents] of Object.entries(p.parts ?? {}))
      await tx`insert into payment_parts (group_id, payment_id, expense_id, amount_cents) values (${group.id}, ${id}, ${expenseIds.get(description)!}, ${cents})`;
  }
}
