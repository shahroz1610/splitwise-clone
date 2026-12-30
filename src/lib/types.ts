export type SplitType = "equal" | "exact" | "percent" | "shares" | "itemized";

export interface Settings {
  group_name: string;
  currency: string;
  simplify_debts: boolean;
}

/** How new expenses in a group start out. Only names people who were active when it was set. */
export interface DefaultSplit {
  split_type: Exclude<SplitType, "exact" | "itemized">;
  /** `value` is a percentage or a number of shares, and 0 for "equal". */
  entries: { member_id: string; value: number }[];
}

export interface Member {
  id: string;
  name: string;
  color: string;
  archived: boolean;
  created_at: string;
  email: string | null;
  avatar_url: string | null;
  /** Whether an account has claimed this member. */
  linked: boolean;
}

/** What an expense can be filed under. Every group has its own list, and there's always one with the id "general". */
export interface Category {
  id: string;
  label: string;
  /** A key of CATEGORY_ICONS. */
  icon: string;
  color: string;
}

/**
 * What an expense was paid in, if that isn't the group's currency. Its other amounts are what this came to in the group's currency, and nothing that adds
 * up amounts looks at this. The rate is the one that was used: it only changes if someone changes it.
 */
export interface Original {
  /** By its code, like "THB". */
  currency: string;
  /** In the smallest unit of that currency: satang, but whole yen, and a thousandth of a Kuwaiti dinar. See decimalsOf. */
  amount: number;
  /** What one of it was in the group's currency, as an exact decimal number, like "2.7261". */
  rate: string;
  /** The day a rate that was looked up is of. Null if someone typed it. */
  rate_date: string | null;
}

export interface ExpenseSplit {
  member_id: string;
  share_cents: number;
  input_value: number | null;
  /** What was entered for them in the currency it was paid in. Only for an exact split with an `original`. */
  original_amount?: number;
}

/** Money spent, or money that came back, such as a refund. Amounts are positive for both; `signed` says which way they count. */
export type ExpenseKind = "expense" | "income";

/** Someone who paid for an expense (or received an income), or part of it. The parts add up to the total. */
export interface ExpensePayer {
  member_id: string;
  paid_cents: number;
  /** The same in the currency they paid in, if the expense has an `original`. */
  original_amount?: number;
}

export interface Expense {
  id: string;
  kind: ExpenseKind;
  description: string;
  amount_cents: number;
  /** Only if it was paid in another currency than the group's. */
  original?: Original;
  /** Who paid, or who received it if it's income. At least one, whoever had most of it first. */
  payers: ExpensePayer[];
  category: string;
  split_type: SplitType;
  expense_date: string;
  notes: string | null;
  created_at: string;
  updated_at: string;
  /** The schedule that made it, which may have been stopped since. Null if someone added it. */
  schedule_id: string | null;
  splits: ExpenseSplit[];
}

/** One line of a bill that's split by item. Several people on it share it equally. */
export interface BillItem {
  /** Null for one that isn't saved yet. It stays the same when the expense is changed. */
  id: string | null;
  name: string;
  amount_cents: number;
  member_ids: string[];
}

/**
 * What the shares of an expense that's split by item come from. What it adds up to is the amount of the expense. The bill of something that was paid in
 * another currency is there twice: in the group's, and as it was entered, with amounts like the one in Original.
 */
export interface Bill {
  items: BillItem[];
  /** These three are shared in proportion to what each person's items come to. 0 if there isn't any. */
  tax_cents: number;
  tip_cents: number;
  discount_cents: number;
}

/** Loaded when an expense is opened, like comments. `updated_at` is the one of the version of the expense it belongs to. */
export type SavedBill = Bill & Pick<Expense, "updated_at"> & { original?: Bill };

/** The link of an expense that's split by item, for picking without an account, and what was picked through it. For people in the group. */
export interface PickLink {
  /** What the link has after the #. */
  token: string;
  expires_at: string;
  /** It doesn't work any more, but the picks can still be used. */
  expired: boolean;
  /** Which version of the expense the items belong to. */
  updated_at: string;
  /** Ids of items, by who picked them. Only people who picked something are in it. */
  picks: Record<string, string[]>;
  picks_version: string;
}

/** All that someone with such a link gets to see. They may be anyone, so nothing goes in here that isn't on the page. */
export interface PickView {
  group_name: string;
  expires_at: string;
  bill: {
    description: string;
    expense_date: string;
    currency: string;
    items: { id: string; name: string; amount_cents: number }[];
    tax_cents: number;
    tip_cents: number;
    discount_cents: number;
    /** What's printed on it, if it was paid in another currency: the amounts of the items by their ids. */
    original?: { currency: string; amount: number; items: Record<string, number>; tax_cents: number; tip_cents: number; discount_cents: number };
  };
  /** Changes with anything on the bill. */
  version: string;
  /** Everyone who's in the group now. */
  people: Pick<Member, "id" | "name" | "color">[];
  picks: PickLink["picks"];
}

export type Frequency = "weekly" | "fortnightly" | "monthly" | "yearly";

/** An expense that repeats: what each new one will be like. */
export interface Schedule extends Pick<Expense, "id" | "kind" | "description" | "amount_cents" | "payers" | "category" | "split_type" | "notes" | "splits"> {
  frequency: Frequency;
  next_date: string;
  /** The last day there can be one. */
  end_date: string | null;
  /** That day is over. */
  ended: boolean;
  updated_at: string;
  /** Why it's paused, like "Ben is no longer in the group". */
  problem: string | null;
}

/** Loaded when an expense is opened. The group only comes with how many there are. */
export interface Comment {
  id: string;
  /** Who wrote it. */
  member_id: string;
  body: string;
  created_at: string;
}

/** How much of a payment is for an expense. Only says what the money was for: no balance looks at it. */
export interface PaymentPart {
  expense_id: string;
  amount_cents: number;
}

export interface Payment {
  id: string;
  from_member: string;
  to_member: string;
  amount_cents: number;
  payment_date: string;
  note: string | null;
  created_at: string;
  updated_at: string;
  /** What it's for, if anyone said so. Together at most the amount, and on no expense more than what's owed. */
  parts: PaymentPart[];
  /** The same for expenses that are deleted. They don't count, unless those are restored. */
  deleted_parts: { description: string; amount_cents: number }[];
}

/** Where someone in the group gets paid. */
export interface PayeeUpi {
  /** Null if they have none, left the group, or it isn't in Indian rupees. */
  upi_id: string | null;
  /** Whether they added or changed it in the last 7 days, or `claimed`. */
  recent: boolean;
  /** Whether their account claimed this person, who was in the group already, in the last 7 days. */
  claimed: boolean;
}

export interface Activity {
  id: number;
  kind: string;
  message: string;
  actor_name: string | null;
  amount_cents: number | null;
  created_at: string;
  /** It's about the latest deletion of something that's still deleted, and that can be brought back. */
  can_restore: boolean;
}

/** One page of what can be restored. */
export interface DeletedItems {
  /** The entries about the deletions, the latest first. */
  items: Activity[];
  /** Where the next page starts, or null if this is the last one. */
  next: number | null;
}

export interface GroupState {
  settings: Settings;
  default_split: DefaultSplit | null;
  members: Member[];
  /** Ids of everyone on an expense or payment, deleted ones included, or on one that repeats, or who has commented. They can be archived, but not deleted. */
  with_history: string[];
  categories: Category[];
  /** Expenses that repeat, the next one first. Without the ones that were stopped. */
  schedules: Schedule[];
  expenses: Expense[];
  payments: Payment[];
  /** How many comments there are, by expense id. Expenses without any aren't in it. */
  comment_counts: Record<string, number>;
  /** Ids of the photos of receipts, by expense id, oldest first. Expenses without any aren't in it. */
  photos: Record<string, string[]>;
  activity: Activity[];
  /** The signed-in user, always linked to a member by the time state is returned. */
  viewer: Account & {
    member_id: string;
    /** Stands for the account without saying anything about it, for what's kept in the browser. */
    account: string;
    /** Whether they want notifications about this group, on devices where they're on. */
    notifications: boolean;
    /** Whether the app can send any at all. */
    push: boolean;
    /** Whether it can read receipts. */
    scan: boolean;
  };
}

/** What a browser needs to listen to Supabase Realtime. */
export interface LiveAccess {
  url: string;
  /** The project's public key. */
  key: string;
  /** Proves who's asking, until it runs out. */
  token: string;
  /** For how many seconds from now. Not until when, because the clock of a device can be wrong. */
  valid_for: number;
  /** As in the state of a group: whose token it is. */
  account: string;
}

/** What was read from a photo of a receipt, to fill in a bill with. Nobody is on the items yet. */
export interface Scan {
  description: string | null;
  date: string | null;
  /** The amount is null, or the name empty, if it couldn't be read. */
  items: { name: string; amount_cents: number | null }[];
  tax_cents: number;
  tip_cents: number;
  discount_cents: number;
  /** What the receipt says it all comes to. */
  total_cents: number | null;
  /** Whether everything only comes to that total if the tax isn't what it says it is. Then the total can be the one that's wrong. */
  total_doubtful: boolean;
  /** What couldn't be read, or needs a look, in sentences. */
  notes: string[];
}

/** The same if the receipt is in another currency than the form: read in each that it can be, because "$" is several. */
export interface ScanInOther {
  /** What's on it. */
  printed: string;
  choices: { currency: string; scan: Scan }[];
}

/** The signed-in account, as shown in the UI. */
export interface Account {
  email: string;
  name: string;
  avatar_url: string | null;
}

/** One row of the group list. */
export interface GroupSummary {
  id: string;
  name: string;
  currency: string;
  member_count: number;
  /** The viewer's balance in this group. Positive: they get money back. */
  net_cents: number;
}

export interface GroupList {
  /** `account` is as in GroupState. */
  viewer: Account & { account: string };
  groups: GroupSummary[];
  /** What the viewer needs to create a group: nothing, the passcode, or it's switched off for them. */
  create: "open" | "passcode" | "disabled";
}

/** What an invite link leads to, once signed in. */
export type InviteDetails =
  | { status: "member"; group_id: string }
  | { status: "removed"; group_name: string; viewer: Account & { account: string } }
  | { status: "open"; group_name: string; viewer: Account & { account: string }; members: Pick<Member, "id" | "name" | "color">[] };

/**
 * Payload the client sends to create/update an expense. Shares are computed on the server. With an `original`, what everyone paid, an exact split and the
 * bill are in that currency, as they were typed, and `amount_cents` is what it came to when it was sent: the server checks it.
 */
export interface ExpenseInput {
  kind: ExpenseKind;
  description: string;
  amount_cents: number;
  /** `to` is the currency of the group that the rate leads to. */
  original?: (Original & { to: string }) | null;
  payers: ExpensePayer[];
  category: string;
  split_type: SplitType;
  expense_date: string;
  notes: string | null;
  /** Participants and their raw input (ignored for "equal"). Empty for "itemized". */
  entries: { member_id: string; value: number }[];
  /** For "itemized", null for anything else. */
  bill: Bill | null;
}

/** Goes along with a new expense, so that it's only saved once, however often it's sent. */
export interface SentAs {
  /** Made on the device when it was entered. */
  id: string;
  /** Who entered it, see `viewer.account`. It's never saved for anyone else. */
  account: string;
  /** What the group counted in. */
  currency: string;
  /** Whether it was kept on the device and is sent by itself now. Then it's only saved if everyone on it and its category are still there. */
  waited: boolean;
}

/** The same for one that repeats. */
export interface ScheduleInput extends Omit<ExpenseInput, "expense_date" | "original"> {
  frequency: Frequency;
  /** The first one, or the next one when changing it. Null to leave the dates as they are. */
  date: string | null;
  end_date: string | null;
  /** Where a day starts when it does for whoever added it, like "Europe/Berlin". */
  time_zone: string;
}

/** An exchange rate that was looked up: what one of the currency was, in the group's, and on which day. */
export interface FoundRate {
  rate: string;
  date: string;
}

export interface PaymentInput {
  from_member: string;
  to_member: string;
  amount_cents: number;
  payment_date: string;
  note: string | null;
  /** Left out to keep what it's for as it is. */
  parts?: PaymentPart[];
}

/** A row of an imported file that's left out, and why. */
export interface LeftOutRow {
  line: number;
  date: string;
  description: string;
  cost: string;
  reason: string;
}

/** What importing a file from Splitwise would do. */
export interface ImportPreview {
  /** One for each column. */
  people: {
    name: string;
    /** Who it probably is. */
    member_id: string | null;
  }[];
  /** What's new. */
  rows: {
    line: number;
    date: string;
    description: string;
    cents: number;
    type: ExpenseKind | "payment";
    category: string;
    /** Who paid how much had to be assumed. */
    assumed: boolean;
    /** The group has something like it, which wasn't imported from the same row. */
    similar: boolean;
    /** What it changes for each person, by their number in `people`. */
    net: { column: number; cents: number }[];
  }[];
  /** How many rows were imported before, and how many of those have been deleted since. */
  already: number;
  already_deleted: number;
  /** What was imported before, is still there, and has no row in this file: how many, and the newest few. */
  missing: { count: number; examples: { date: string; description: string; cents: number }[] };
  skipped: LeftOutRow[];
  problems: LeftOutRow[];
  /** People whose total at the end of the file isn't what its rows add up to. */
  totals_differ: string[];
}

export interface ImportResult {
  expenses: number;
  payments: number;
}
