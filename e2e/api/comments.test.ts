import { expect, test } from "bun:test";
import type { Comment } from "../../src/lib/types";
import { groupRows, sql, untilWaitingFor } from "../support/database";
import { newGroup, newUser, type User } from "../support/fixtures";

async function dinner() {
  const [anna, ben] = await Promise.all([newUser("Anna"), newUser("Ben")]);
  const group = await newGroup(anna, { people: ["Ben", "Cleo"] });
  await group.join(ben, "Ben");
  const id = await group.addExpense({ paidBy: group.people.Anna, among: [group.people.Anna] });
  const path = group.path(`/expenses/${id}/comments`);
  const say = async (user: User, body: string): Promise<string> => (await user.must("POST", path, { body })).id;
  const read = (user = anna): Promise<Comment[]> => user.must("GET", path);
  const remove = () => anna.must("DELETE", group.path(`/expenses/${id}`));
  const restore = async () => anna.must("POST", group.path(`/activity/${(await group.state()).activity.find((a) => a.can_restore)!.id}/restore`));
  return { anna, ben, group, p: group.people, id, path, say, read, remove, restore };
}

test("everyone in the group reads the same comments, oldest first, exactly as they were typed", async () => {
  const { anna, ben, group, p, id, say, read } = await dinner();
  expect(await read()).toEqual([]);
  expect((await group.state()).comment_counts).toEqual({});
  const texts = ["  Two\nlines, and <b>no</b> HTML\n ", "👍", "Last"];
  const ids = [await say(anna, texts[0]), await say(ben, texts[1]), await say(anna, texts[2])];
  const comments = await read();
  expect(comments.map((c) => [c.id, c.member_id, c.body])).toEqual([
    [ids[0], p.Anna, texts[0].trim()],
    [ids[1], p.Ben, texts[1]],
    [ids[2], p.Anna, texts[2]],
  ]);
  expect(await read(ben)).toEqual(comments);
  expect((await group.state(ben)).comment_counts).toEqual({ [id]: 3 });
});

test("a comment has 1 to 1,000 characters, and the author can't be chosen", async () => {
  const { anna, group, p, path, say, read } = await dinner();
  const before = await groupRows(group.id);
  for (const body of ["", " \n ", "x".repeat(1001), 5, null, undefined, ["x"]]) expect((await anna.send("POST", path, { body })).status, String(body).slice(0, 9)).toBe(400);
  expect(await groupRows(group.id)).toEqual(before);
  await say(anna, ` ${"x".repeat(1000)} `);
  await anna.must("POST", path, { body: "Hi", member_id: p.Ben, group_id: "x", actor_name: "Ben" });
  expect((await read()).map((c) => c.member_id)).toEqual([p.Anna, p.Anna]);
});

test("adding one is logged with the expense, without quoting it", async () => {
  const { ben, group, id, say } = await dinner();
  await say(ben, "Our secret");
  const state = await ben.send("GET", group.path("/state"));
  expect(state.data.activity[0]).toMatchObject({ kind: "comment_added", message: "Commented on “Dinner”", actor_name: "Ben", can_restore: false });
  expect(state.text).not.toContain("secret");
  const [{ expense_id }] = await sql`select expense_id from activity where group_id = ${group.id} order by id desc limit 1`;
  expect(expense_id).toBe(id);
});

test("only the author can delete a comment, once", async () => {
  const { anna, ben, group, p, path, say, read } = await dinner();
  const [one, two] = [await say(anna, "Mine"), await say(ben, "Yours")];
  const before = await groupRows(group.id);
  expect((await anna.send("DELETE", `${path}/${two}`)).status).toBe(403);
  for (const id of [p.Anna, "nonsense"]) expect((await anna.send("DELETE", `${path}/${id}`)).status).toBe(404);
  expect(await groupRows(group.id)).toEqual(before);
  await anna.must("DELETE", `${path}/${one}`);
  expect((await anna.send("DELETE", `${path}/${one}`)).status).toBe(404);
  expect((await read()).map((c) => c.id)).toEqual([two]);
});

test("a deleted expense keeps its comments out of reach until it's restored", async () => {
  const { anna, group, id, path, say, read, remove, restore } = await dinner();
  const comment = await say(anna, "Kept");
  const before = await read();
  await remove();
  const deleted = await groupRows(group.id);
  for (const [method, to, body] of [
    ["GET", path],
    ["POST", path, { body: "Late" }],
    ["DELETE", `${path}/${comment}`],
  ] as const) {
    const reply = await anna.send(method, to, body);
    expect([reply.status, reply.data], method).toEqual([404, { error: "Expense not found." }]);
  }
  expect(await groupRows(group.id)).toEqual(deleted);
  await restore();
  expect(await read()).toEqual(before);
  expect((await group.state()).comment_counts).toEqual({ [id]: 1 });
});

test("a comment sent while the expense is being deleted is refused", async () => {
  const { anna, group, id, path } = await dinner();
  const { reply } = await sql.begin(async (tx) => {
    await tx`select set_deleted(${group.id}, ${id}, null, true, 'Ben', 'Deleted it')`;
    const reply = anna.send("POST", path, { body: "Late" });
    await untilWaitingFor(tx);
    return { reply };
  });
  expect((await reply).status).toBe(404);
  expect((await groupRows(group.id)).comments).toBeNull();
});

test("whoever has commented can be archived but not deleted, and their comments stay", async () => {
  const { anna, ben, group, p, say, read } = await dinner();
  expect((await group.state()).with_history).toEqual([p.Anna]);
  const id = await say(ben, "I was here");
  expect((await group.state()).with_history.toSorted()).toEqual([p.Anna, p.Ben].toSorted());
  const reply = await anna.send("DELETE", group.path(`/members/${p.Ben}`));
  expect([reply.status, reply.data.error]).toEqual([409, expect.stringContaining("Ben has expenses, payments or comments")]);
  await anna.must("PATCH", group.path(`/members/${p.Ben}`), { archived: true });
  expect((await read()).map((c) => [c.id, c.member_id])).toEqual([[id, p.Ben]]);
});

test("counts and comments are complete beyond the 1,000 rows the API returns at once", async () => {
  const { anna, group, p, id, read } = await dinner();
  const other = await group.addExpense({ paidBy: p.Anna, among: [p.Anna] });
  for (const [expense, n] of [
    [id, 1203],
    [other, 2],
  ]) {
    await sql`insert into comments (group_id, expense_id, member_id, body, created_at)
      select ${group.id}, ${expense}, ${p.Anna}, 'Comment ' || n, now() + n * interval '1 second' from generate_series(1, ${n}::int) n`;
  }
  expect((await group.state(anna)).comment_counts).toEqual({ [id]: 1203, [other]: 2 });
  expect((await read()).map((c) => c.body)).toEqual(Array.from({ length: 1203 }, (_, i) => `Comment ${i + 1}`));
});
