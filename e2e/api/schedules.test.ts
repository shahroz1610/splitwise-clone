import { describe, expect, test } from "bun:test";
import { LOCAL_CRON_SECRET } from "../../scripts/local-stack";
import type { Frequency } from "../../src/lib/types";
import { Client } from "../support/client";
import { groupRows, sql, untilWaitingFor } from "../support/database";
import { expense, NO_SUCH_ID, newGroup, newUser, schedule, utcDate } from "../support/fixtures";

async function flat() {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { people: ["Ben", "Cleo"] });
  const { Anna, Ben, Cleo } = group.people;
  /** Create what's due at some moment, the way loading the group does now. */
  const createAt = async (now: string): Promise<string[]> => (await sql`select create_due_expenses(${group.id}, ${now}::timestamptz) as ids`)[0].ids;
  const dates = async () =>
    (await sql`select occurrence_date::text as d from expenses where group_id = ${group.id} and schedule_id is not null order by 1`).map((r: { d: string }) => r.d);
  /** As if it had been added that many days earlier. */
  const age = (id: string, days: number) => sql`update schedules set start_date = start_date - ${days}::int where id = ${id}`;
  const only = async () => (await group.state()).schedules[0];
  return {
    anna,
    group,
    p: group.people,
    createAt,
    dates,
    age,
    only,
    rent: { paidBy: Anna, among: [Anna, Ben], cents: 90000 },
    withCleo: { paidBy: Anna, among: [Anna, Cleo], cents: 90000 },
  };
}

/** The first occurrences of something, as the database works them out. */
async function occurrences(start: string, frequency: Frequency, count: number): Promise<string[]> {
  const rows = await sql`select occurrence_date(${start}::date, ${frequency}, n)::text as d from generate_series(0, ${count - 1}::int) as n order by n`;
  return rows.map((r: { d: string }) => r.d);
}

describe("on which dates", () => {
  test("monthly from the 31st is on the last day of shorter months, and returns to the 31st", async () => {
    expect(await occurrences("2027-10-31", "monthly", 8)).toEqual(["2027-10-31", "2027-11-30", "2027-12-31", "2028-01-31", "2028-02-29", "2028-03-31", "2028-04-30", "2028-05-31"]);
    expect(await occurrences("2027-01-30", "monthly", 3)).toEqual(["2027-01-30", "2027-02-28", "2027-03-30"]);
    expect(await occurrences("2027-01-29", "monthly", 3)).toEqual(["2027-01-29", "2027-02-28", "2027-03-29"]);
  });

  test("yearly from 29 February is on the 28th in other years, and returns to the 29th", async () => {
    expect(await occurrences("2028-02-29", "yearly", 5)).toEqual(["2028-02-29", "2029-02-28", "2030-02-28", "2031-02-28", "2032-02-29"]);
    expect(await occurrences("2028-02-28", "yearly", 2)).toEqual(["2028-02-28", "2029-02-28"]);
  });

  test("weekly and fortnightly stay on the same weekday, also when the clocks change", async () => {
    expect(await occurrences("2027-03-21", "weekly", 3)).toEqual(["2027-03-21", "2027-03-28", "2027-04-04"]);
    expect(await occurrences("2027-10-24", "fortnightly", 3)).toEqual(["2027-10-24", "2027-11-07", "2027-11-21"]);
  });

  test("every occurrence for years is right, compared with counting it out here", async () => {
    const pad = (n: number) => String(n).padStart(2, "0");
    for (const day of [1, 28, 29, 30, 31]) {
      const expected = Array.from({ length: 60 }, (_, n) => {
        const [y, m] = [2027 + Math.floor(n / 12), (n % 12) + 1];
        return `${y}-${pad(m)}-${pad(Math.min(day, new Date(Date.UTC(y, m, 0)).getUTCDate()))}`;
      });
      expect(await occurrences(`2027-01-${pad(day)}`, "monthly", 60)).toEqual(expected);
    }
  });

  test.each([
    // Midnight there is at another time in UTC, and at yet another one in summer.
    ["Europe/Berlin", "2027-01-15", "2027-01-14T22:59:59Z", "2027-01-14T23:00:00Z"],
    ["Europe/Berlin", "2027-07-15", "2027-07-14T21:59:59Z", "2027-07-14T22:00:00Z"],
    // The days on which the clocks change.
    ["Europe/Berlin", "2027-03-28", "2027-03-27T22:59:59Z", "2027-03-27T23:00:00Z"],
    ["Europe/Berlin", "2027-10-31", "2027-10-30T21:59:59Z", "2027-10-30T22:00:00Z"],
    // Here they change at midnight, so this day starts at one.
    ["America/Santiago", "2027-09-05", "2027-09-05T03:59:59Z", "2027-09-05T04:00:00Z"],
    ["America/Los_Angeles", "2027-01-15", "2027-01-15T07:59:59Z", "2027-01-15T08:00:00Z"],
    ["Asia/Kolkata", "2027-01-15", "2027-01-14T18:29:59Z", "2027-01-14T18:30:00Z"],
    // The first and the last place on earth where a day starts.
    ["Pacific/Kiritimati", "2027-01-15", "2027-01-14T09:59:59Z", "2027-01-14T10:00:00Z"],
    ["Pacific/Pago_Pago", "2027-01-15", "2027-01-15T10:59:59Z", "2027-01-15T11:00:00Z"],
  ])("a day starts at midnight in %s (%s)", async (time_zone, date, before, from) => {
    const { anna, group, rent, createAt, dates } = await flat();
    await anna.must("POST", group.path("/schedules"), { ...schedule({ ...rent, date }), time_zone });
    expect(await createAt(before)).toEqual([]);
    expect(await createAt(from)).toHaveLength(1);
    expect(await dates()).toEqual([date]);
  });
});

describe("creating what's due", () => {
  test("one from today is there at once, like any expense, and logged as made by itself", async () => {
    const { anna, group, p, rent } = await flat();
    const id = await group.addSchedule({ ...rent, description: "Flat rent", paidBy: { [p.Anna]: 60000, [p.Ben]: 30000 }, split: "shares", among: { [p.Anna]: 2, [p.Ben]: 1 } });
    const { expenses, schedules, activity } = await group.state();
    expect(expenses).toMatchObject([{ description: "Flat rent", amount_cents: 90000, expense_date: utcDate(), schedule_id: id, split_type: "shares", category: "food" }]);
    expect(expenses[0].payers.toSorted((a, b) => b.paid_cents - a.paid_cents)).toEqual([
      { member_id: p.Anna, paid_cents: 60000 },
      { member_id: p.Ben, paid_cents: 30000 },
    ]);
    expect(expenses[0].splits.toSorted((a, b) => b.share_cents - a.share_cents)).toEqual([
      { member_id: p.Anna, share_cents: 60000, input_value: 2 },
      { member_id: p.Ben, share_cents: 30000, input_value: 1 },
    ]);
    expect(schedules).toMatchObject([{ id, frequency: "monthly", ended: false, problem: null }]);
    expect(schedules[0].next_date > utcDate(27)).toBe(true);
    expect(activity.slice(0, 2)).toMatchObject([
      { kind: "expense_repeated", message: "Added “Flat rent” — 900.00 USD, which repeats every month", actor_name: null, amount_cents: 90000 },
      { kind: "schedule_added", message: "Added the repeating “Flat rent” — $900.00, every month", actor_name: "Anna" },
    ]);
    // An expense someone adds isn't marked.
    await anna.must("POST", group.path("/expenses"), expense({ paidBy: p.Anna, among: [p.Ben] }));
    expect((await group.state()).expenses.filter((e) => e.schedule_id === null)).toHaveLength(1);
  });

  test("one from tomorrow isn't there yet", async () => {
    const { group, rent } = await flat();
    // Two days, in case it's midnight.
    await group.addSchedule({ ...rent, date: utcDate(2) });
    const { expenses, schedules } = await group.state();
    expect([expenses, schedules[0].next_date]).toEqual([[], utcDate(2)]);
  });

  test("missed ones are caught up on when the group list loads, and are in the balance it shows", async () => {
    const { anna, group, rent, age, dates } = await flat();
    const id = await group.addSchedule({ ...rent, frequency: "weekly", date: utcDate(3) });
    await age(id, 24);
    const list = await anna.must("GET", "/api/groups");
    expect(list.groups[0]).toMatchObject({ net_cents: 4 * 45000 });
    expect(list.groups[0]).not.toHaveProperty("has_due");
    expect(await dates()).toEqual([-21, -14, -7, 0].map(utcDate));
    expect((await group.state()).expenses).toHaveLength(4);
  });

  test("the same goes for the group itself and for its export", async () => {
    for (const path of ["/state", "/export"]) {
      const { anna, group, rent, age } = await flat();
      await age(await group.addSchedule({ ...rent, date: utcDate(3) }), 3);
      const reply = await anna.send("GET", group.path(path));
      if (path === "/state") expect(reply.data.expenses).toHaveLength(1);
      else expect(reply.text).toContain("Rent");
    }
  });

  test("simultaneous requests create each occurrence once", async () => {
    const { anna, group, rent, age, dates } = await flat();
    const ids = await Promise.all(["Rent", "Internet", "Cleaner"].map((description) => group.addSchedule({ ...rent, description, frequency: "weekly", date: utcDate(1) })));
    await Promise.all(ids.map((id) => age(id, 15)));
    const cron = () => new Client().send("GET", "/api/cron/daily", undefined, { authorization: `Bearer ${LOCAL_CRON_SECRET}` });
    const replies = await Promise.all([...Array(8)].map((_, i) => (i % 4 === 3 ? cron() : anna.send("GET", i % 2 ? "/api/groups" : group.path("/state")))));
    expect(replies.map((r) => r.status)).toEqual(Array(8).fill(200));
    expect(await dates()).toEqual([-14, -14, -14, -7, -7, -7, 0, 0, 0].map(utcDate));
    expect((await group.state()).activity.filter((a) => a.kind === "expense_repeated")).toHaveLength(9);
  });

  test("a second call waits for the first, and then has nothing left to do", async () => {
    const { group, rent } = await flat();
    await group.addSchedule({ ...rent, date: "2030-01-31" });
    const second = await sql.begin(async (tx) => {
      const [{ ids }] = await tx`select create_due_expenses(${group.id}, '2030-04-30T12:00Z') as ids`;
      expect(ids).toHaveLength(4);
      const waiting = sql`select create_due_expenses(${group.id}, '2030-04-30T12:00Z') as ids`.then((r) => r[0].ids);
      await untilWaitingFor(tx);
      return { waiting };
    });
    expect(await second.waiting).toEqual([]);
  });

  test("the database refuses a second expense for the same occurrence", async () => {
    const { group, p, rent } = await flat();
    const id = await group.addSchedule(rent);
    const other = await group.addExpense({ paidBy: p.Anna, among: [p.Ben] });
    expect(sql`update expenses set schedule_id = ${id}, occurrence_date = ${utcDate()} where id = ${other}`.execute()).rejects.toThrow("expenses_occurrence_key");
  });

  test("at most 60 at a time, and the next call goes on from there", async () => {
    const { group, rent, createAt, dates } = await flat();
    await group.addSchedule({ ...rent, frequency: "weekly", date: "2030-01-07" });
    const now = "2031-06-30T12:00Z";
    expect([(await createAt(now)).length, (await createAt(now)).length, (await createAt(now)).length]).toEqual([60, 18, 0]);
    const all = await dates();
    expect([all.length, new Set(all).size, all[0], all.at(-1)]).toEqual([78, 78, "2030-01-07", "2031-06-30"]);
  });

  test("not after the end date, but still on it", async () => {
    const { group, rent, createAt, dates } = await flat();
    await group.addSchedule({ ...rent, date: "2030-01-31", end: "2030-03-31" });
    await createAt("2030-12-01T12:00Z");
    expect(await dates()).toEqual(["2030-01-31", "2030-02-28", "2030-03-31"]);
    expect((await group.state()).schedules).toMatchObject([{ ended: true, next_date: "2030-04-30" }]);
  });

  test("deleting one doesn't bring it back, and it can be restored or moved to another day", async () => {
    const { anna, group, rent, dates } = await flat();
    await group.addSchedule(rent);
    const [e] = (await group.state()).expenses;
    await anna.must("DELETE", group.path(`/expenses/${e.id}`));
    const deleted = await group.state();
    expect(deleted.expenses).toEqual([]);
    await anna.must("POST", group.path(`/activity/${deleted.activity[0].id}/restore`));
    expect((await group.state()).expenses).toMatchObject([{ id: e.id, schedule_id: e.schedule_id }]);
    await anna.must("PUT", group.path(`/expenses/${e.id}`), { ...expense({ ...rent, description: "Moved" }), expense_date: "2026-01-05" });
    expect((await group.state()).expenses).toMatchObject([{ id: e.id, expense_date: "2026-01-05", schedule_id: e.schedule_id }]);
    expect(await dates()).toEqual([utcDate()]);
  });
});

describe("changing one", () => {
  test("is about the ones still to come", async () => {
    const { anna, group, p, rent, createAt } = await flat();
    const id = await group.addSchedule({ ...rent, date: "2030-01-31" });
    await createAt("2030-02-28T12:00Z");
    const before = (await group.state()).expenses;
    await anna.must("PUT", group.path(`/schedules/${id}`), schedule({ paidBy: p.Ben, among: [p.Anna, p.Ben], cents: 100000, description: "Higher rent", date: null }));
    const after = await group.state();
    expect(after.expenses).toEqual(before);
    // Still from the 31st, not from the 28th.
    expect(after.schedules).toMatchObject([{ id, description: "Higher rent", next_date: "2030-03-31", payers: [{ member_id: p.Ben, paid_cents: 100000 }] }]);
    await createAt("2030-03-31T12:00Z");
    expect((await group.state()).expenses.find((e) => e.expense_date === "2030-03-31")).toMatchObject({ description: "Higher rent", amount_cents: 100000 });
  });

  test("what was due before is still made the way it was", async () => {
    const { anna, group, rent, age } = await flat();
    const id = await group.addSchedule({ ...rent, date: utcDate(3) });
    await age(id, 4);
    await anna.must("PUT", group.path(`/schedules/${id}`), schedule({ ...rent, cents: 1, date: null }));
    expect((await group.state()).expenses).toMatchObject([{ amount_cents: 90000 }]);
  });

  test("another date or frequency goes on from there, and never fills in the past", async () => {
    const { anna, group, rent, createAt, dates, only } = await flat();
    const id = await group.addSchedule({ ...rent, date: "2030-01-31" });
    const change = (s: Partial<Parameters<typeof schedule>[0]>) => anna.must("PUT", group.path(`/schedules/${id}`), schedule({ ...rent, ...s }));
    await createAt("2030-01-31T12:00Z");
    await change({ date: "2030-03-05" });
    expect((await only()).next_date).toBe("2030-03-05");
    await change({ date: null, frequency: "weekly" });
    await createAt("2030-03-20T12:00Z");
    expect(await dates()).toEqual(["2030-01-31", "2030-03-05", "2030-03-12", "2030-03-19"]);
    // Back to a date it already had: that one isn't made twice.
    await change({ date: "2030-03-12", frequency: "weekly" });
    await createAt("2030-03-26T12:00Z");
    expect(await dates()).toEqual(["2030-01-31", "2030-03-05", "2030-03-12", "2030-03-19", "2030-03-26"]);
    // A date long ago means the next one from today on that fits.
    await change({ date: utcDate(-20), frequency: "weekly" });
    expect([(await only()).next_date, (await dates()).length]).toEqual([utcDate(1), 5]);
  });

  test("stopping one keeps its expenses, and there are no more", async () => {
    const { anna, group, p, rent, createAt, dates } = await flat();
    const id = await group.addSchedule({ ...rent, among: [p.Cleo], date: "2030-01-31" });
    await createAt("2030-02-28T12:00Z");
    await anna.must("DELETE", group.path(`/schedules/${id}`));
    expect(await createAt("2031-01-01T12:00Z")).toEqual([]);
    const { schedules, expenses, activity } = await group.state();
    expect([schedules, expenses.map((e) => e.schedule_id), (await dates()).length]).toEqual([[], [id, id], 2]);
    expect(activity[0]).toMatchObject({ kind: "schedule_stopped", message: "Stopped repeating “Rent”", actor_name: "Anna" });
    for (const method of ["DELETE", "PUT"]) expect((await anna.send(method, group.path(`/schedules/${id}`), schedule(rent))).status).toBe(404);
    expect((await anna.send("DELETE", group.path(`/schedules/${NO_SUCH_ID}`))).status).toBe(404);
  });

  test("stopping it while an occurrence is being made leaves either both or neither", async () => {
    const { anna, group, rent, age } = await flat();
    const id = await group.addSchedule({ ...rent, date: utcDate(3) });
    await age(id, 3);
    const stopping = await sql.begin(async (tx) => {
      await tx`select create_due_expenses(${group.id})`;
      const reply = anna.send("DELETE", group.path(`/schedules/${id}`));
      await untilWaitingFor(tx);
      return { reply };
    });
    expect((await stopping.reply).status).toBe(200);
    const { schedules, expenses } = await group.state();
    expect([schedules.length, expenses.length, expenses[0].splits.length]).toEqual([0, 1, 2]);
  });
});

describe("when someone in it leaves", () => {
  test("it's paused and says why, and what's missed meanwhile isn't added later", async () => {
    const { anna, group, p, withCleo, age, dates, only } = await flat();
    const id = await group.addSchedule({ ...withCleo, frequency: "weekly", date: utcDate(3) });
    const cleo = (archived: boolean) => anna.must("PATCH", group.path(`/members/${p.Cleo}`), { archived });
    // One is due before she leaves, and is still with her.
    await age(id, 4);
    await group.state();
    await group.addPayment(p.Cleo, p.Anna, 45000);
    await cleo(true);
    expect(await dates()).toEqual([utcDate(-1)]);
    expect((await only()).problem).toBe("Cleo is no longer in the group");
    // Two weeks later.
    await sql`update expenses set occurrence_date = occurrence_date - 14 where schedule_id = ${id}`;
    await age(id, 14);
    const { expenses, activity, schedules } = await group.state();
    expect([expenses.length, schedules[0].next_date]).toEqual([1, utcDate(6)]);
    expect(activity[0]).toMatchObject({ kind: "schedule_skipped", message: "Skipped “Rent” 2 times, because Cleo is no longer in the group", actor_name: null });
    await cleo(false);
    const back = await group.state();
    expect([back.expenses.length, back.schedules[0].problem, back.schedules[0].next_date]).toEqual([1, null, utcDate(6)]);
  });

  test("coming back, or being taken out of it, doesn't add the ones that were due while it was paused", async () => {
    for (const fix of ["return", "edit"]) {
      const { anna, group, p, rent, withCleo, age, dates } = await flat();
      const id = await group.addSchedule({ ...withCleo, frequency: "weekly", date: utcDate(3) });
      await anna.must("PATCH", group.path(`/members/${p.Cleo}`), { archived: true });
      await age(id, 24);
      if (fix === "return") await anna.must("PATCH", group.path(`/members/${p.Cleo}`), { archived: false });
      else await anna.must("PUT", group.path(`/schedules/${id}`), schedule({ ...rent, frequency: "weekly", date: null }));
      const { schedules, expenses } = await group.state();
      expect([schedules[0].problem, schedules[0].next_date, expenses, await dates()], fix).toEqual([null, utcDate(7), [], []]);
    }
  });

  test("they can't be put on one, or deleted while they're on one", async () => {
    const { anna, group, p, rent, withCleo } = await flat();
    const id = await group.addSchedule({ ...withCleo, date: utcDate(3) });
    expect((await group.state()).with_history).toContain(p.Cleo);
    const reply = await anna.send("DELETE", group.path(`/members/${p.Cleo}`));
    expect([reply.status, reply.data.error]).toEqual([409, expect.stringContaining("so do expenses that repeat")]);
    await anna.must("PATCH", group.path(`/members/${p.Cleo}`), { archived: true });
    for (const body of [withCleo, { ...rent, paidBy: p.Cleo }]) {
      for (const [method, path] of [
        ["POST", "/schedules"],
        ["PUT", `/schedules/${id}`],
      ])
        expect((await anna.send(method, group.path(path), schedule(body))).status).toBe(400);
    }
    // Stopped, it no longer needs them.
    await anna.must("DELETE", group.path(`/schedules/${id}`));
    await anna.must("DELETE", group.path(`/members/${p.Cleo}`));
  });
});

test("removing a category moves what repeats with it to General", async () => {
  const { anna, group, rent, createAt, only } = await flat();
  await group.addSchedule({ ...rent, date: "2030-01-31" });
  expect(await anna.must("DELETE", group.path("/categories/food"))).toEqual({ moved: 0 });
  expect((await only()).category).toBe("general");
  await createAt("2030-01-31T12:00Z");
  expect((await group.state()).expenses).toMatchObject([{ category: "general" }]);
});

test("what doesn't make sense is refused, and nothing is saved", async () => {
  const { anna, group, p, rent } = await flat();
  const id = await group.addSchedule({ ...rent, date: utcDate(3) });
  const before = await groupRows(group.id);
  const good = schedule({ ...rent, date: utcDate(3) });
  const bad: Record<string, unknown>[] = [
    { frequency: "daily" },
    { frequency: undefined },
    { date: "2026-02-30" },
    { date: "soon" },
    { end_date: "2026-13-01" },
    { end_date: utcDate(2) },
    { amount_cents: 0 },
    { description: "" },
    { payers: [] },
    { payers: [{ member_id: p.Anna, paid_cents: 1 }] },
    { entries: [] },
    { split_type: "exact", entries: [{ member_id: p.Anna, value: 5 }] },
  ];
  for (const change of bad) {
    expect((await anna.send("POST", group.path("/schedules"), { ...good, ...change })).status, JSON.stringify(change)).toBe(400);
    expect((await anna.send("PUT", group.path(`/schedules/${id}`), { ...good, ...change })).status, JSON.stringify(change)).toBe(400);
  }
  // Only a new one says from when on, and where.
  for (const change of [{ date: null }, { date: utcDate(-370) }, { time_zone: "Mars/Olympus" }, { time_zone: "FOO+3" }, { time_zone: "" }, { time_zone: undefined }]) {
    expect((await anna.send("POST", group.path("/schedules"), { ...good, ...change })).status, JSON.stringify(change)).toBe(400);
  }
  expect(await groupRows(group.id)).toEqual(before);
});

describe("the daily call", () => {
  const call = (headers: Record<string, string>) => new Client().send("GET", "/api/cron/daily", undefined, headers);

  test("creates what's due in groups nobody opened", async () => {
    const { group, rent, age, dates } = await flat();
    await age(await group.addSchedule({ ...rent, date: utcDate(3) }), 3);
    const reply = await call({ authorization: `Bearer ${LOCAL_CRON_SECRET}` });
    expect([reply.status, reply.data.failed, reply.data.left]).toEqual([200, 0, 0]);
    expect(await dates()).toEqual([utcDate()]);
  });

  test("is refused without the secret", async () => {
    const { anna, group } = await flat();
    for (const headers of [{}, { authorization: "" }, { authorization: "Bearer " }, { authorization: "Bearer wrong" }, { authorization: LOCAL_CRON_SECRET }] as Record<
      string,
      string
    >[])
      expect((await call(headers)).status, JSON.stringify(headers)).toBe(401);
    expect((await anna.send("GET", "/api/cron/daily")).status).toBe(401);
    expect(group.id).toBeTruthy();
  });
});
