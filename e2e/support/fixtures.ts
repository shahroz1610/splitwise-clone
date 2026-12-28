import { randomUUID } from "node:crypto";
import { authAdmin } from "../../scripts/auth-admin";
import { LOCAL_PASSCODE, parseStack, SetupError, STACK_ENV } from "../../scripts/local-stack";
import { billTotal } from "../../src/lib/bill";
import { convert } from "../../src/lib/currency";
import type { Bill, ExpenseKind, Frequency, GroupState, SplitType } from "../../src/lib/types";
import { Client } from "./client";

const status = process.env[STACK_ENV];
if (!status) throw new SetupError("Run these through `bun run test:api`, `test:browser` or `test:e2e`: they need the app and the local stack.");
export const stack = parseStack(status);

export const PASSWORD = "password123";
export const PASSCODE = LOCAL_PASSCODE;
/** Well formed, but nothing has this id. */
export const NO_SUCH_ID = "11111111-1111-4111-8111-111111111111";

/** Different on every run, so tests never meet each other's data or the seeded demo groups. */
export const uniqueEmail = (name: string) => `${name.toLowerCase()}-${randomUUID().slice(0, 13)}@example.com`;

export class User extends Client {
  constructor(
    readonly name: string,
    readonly email: string,
  ) {
    super();
  }

  signIn(password = PASSWORD) {
    return this.must("POST", "/auth/email/login", { email: this.email, password });
  }
}

/** A new, confirmed account. */
export async function createAccount(name: string) {
  const user = new User(name, uniqueEmail(name));
  if (!(await authAdmin(stack).createUser({ name, email: user.email, password: PASSWORD }))) throw new Error(`${user.email} already exists`);
  return user;
}

/** A new account, signed in. */
export async function newUser(name: string) {
  const user = await createAccount(name);
  await user.signIn();
  return user;
}

export class Group {
  constructor(
    readonly id: string,
    readonly name: string,
    readonly owner: User,
    /** Member ids by name. */
    readonly people: Record<string, string>,
  ) {}

  /** API path inside this group. */
  path(rest: string) {
    return `/api/groups/${this.id}${rest}`;
  }

  state(as: Client = this.owner): Promise<GroupState> {
    return as.must("GET", this.path("/state"));
  }

  async inviteCode(): Promise<string> {
    return (await this.owner.must("GET", this.path("/invite"))).invite_code;
  }

  /** Have someone join by claiming the person with this name. */
  async join(user: User, claim: string) {
    await user.must("POST", "/api/join", { code: await this.inviteCode(), member_id: this.people[claim] });
  }

  async addExpense(e: Parameters<typeof expense>[0]): Promise<string> {
    return (await this.owner.must("POST", this.path("/expenses"), expense(e))).id;
  }

  async addItemized(e: Parameters<typeof itemized>[0]): Promise<string> {
    return (await this.owner.must("POST", this.path("/expenses"), itemized(e))).id;
  }

  async addSchedule(s: Parameters<typeof schedule>[0]): Promise<string> {
    return (await this.owner.must("POST", this.path("/schedules"), schedule(s))).id;
  }

  async addPayment(from: string, to: string, cents: number, parts?: Record<string, number>): Promise<string> {
    return (await this.owner.must("POST", this.path("/payments"), payment(from, to, cents, parts))).id;
  }
}

/** A new group owned by `owner`, with extra people who haven't joined. */
export async function newGroup(owner: User, { name = "Trip", currency = "USD", people = [] as string[] } = {}) {
  const { id } = await owner.must("POST", "/api/groups", { name, currency, member_name: owner.name, passcode: PASSCODE });
  const group = new Group(id, name, owner, {});
  // One at a time, so they're listed in this order.
  for (const person of people) await owner.must("POST", group.path("/members"), { name: person });
  for (const m of (await group.state()).members) group.people[m.name] = m.id;
  return group;
}

/** Request body for an expense. `paidBy` is one person, or what each of several paid in cents (or received, for income). `among` is who shares it, with what was typed next to them (unused for "equal"). */
export function expense({
  paidBy,
  among,
  cents = 1000,
  split = "equal",
  description = "Dinner",
  kind = "expense",
}: {
  paidBy: string | Record<string, number>;
  among: string[] | Record<string, number>;
  cents?: number;
  split?: SplitType;
  description?: string;
  kind?: ExpenseKind;
}) {
  const entries = Array.isArray(among) ? among.map((id) => [id, 0] as const) : Object.entries(among);
  return {
    kind,
    description,
    amount_cents: cents,
    payers: Object.entries(typeof paidBy === "string" ? { [paidBy]: cents } : paidBy).map(([member_id, paid_cents]) => ({ member_id, paid_cents })),
    category: "food",
    split_type: split,
    expense_date: "2026-06-01",
    notes: null,
    entries: entries.map(([member_id, value]) => ({ member_id, value })),
  };
}

/** Request body for an expense that's split by item. The amount is what the items come to. */
export function itemized({
  paidBy,
  items,
  tax = 0,
  tip = 0,
  discount = 0,
  description = "Dinner",
}: {
  paidBy: string;
  items: [name: string, cents: number, people: string[]][];
  tax?: number;
  tip?: number;
  discount?: number;
  description?: string;
}) {
  const bill: Bill = {
    items: items.map(([name, amount_cents, member_ids]) => ({ id: null, name, amount_cents, member_ids })),
    tax_cents: tax,
    tip_cents: tip,
    discount_cents: discount,
  };
  return { ...expense({ paidBy, among: [], cents: billTotal(bill), description }), split_type: "itemized", bill };
}

/** The body of an expense made with one of the two above, as if all that's in it was in another currency, in its smallest unit. `to` is what the group counts in. */
export function paidIn<E extends { amount_cents: number }>(currency: string, rate: string, body: E, { to = "INR", day = null }: { to?: string; day?: string | null } = {}) {
  const amount = body.amount_cents;
  return { ...body, amount_cents: convert({ amount, currency, rate }, to), original: { currency, to, amount, rate, rate_date: day } };
}

/** Request body for an expense that repeats, every month from today unless it's said otherwise. */
export function schedule({
  frequency = "monthly",
  date = utcDate(),
  end = null,
  ...e
}: Parameters<typeof expense>[0] & { frequency?: Frequency; date?: string | null; end?: string | null }) {
  const { expense_date, ...rest } = expense({ description: "Rent", ...e });
  return { ...rest, frequency, date, end_date: end, time_zone: "UTC" };
}

/** The date in UTC, some days from now. */
export const utcDate = (days = 0) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

/** Request body for a payment. `parts` is how much of it is for which expenses, by id. Without, nothing is said about that. */
export function payment(from: string, to: string, cents = 100, parts?: Record<string, number>) {
  return {
    from_member: from,
    to_member: to,
    amount_cents: cents,
    payment_date: "2026-06-02",
    note: null,
    ...(parts && { parts: Object.entries(parts).map(([expense_id, amount_cents]) => ({ expense_id, amount_cents })) }),
  };
}
