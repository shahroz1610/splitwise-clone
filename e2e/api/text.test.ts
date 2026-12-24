import { describe, expect, test } from "bun:test";
import { expense, itemized, newGroup, newUser, payment } from "../support/fixtures";

/** Every kind of text someone can enter: how to send it, and how to read what was saved. */
async function fields() {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { people: ["Ben"] });
  const { Anna, Ben } = group.people;
  const id = await group.addItemized({ paidBy: Anna, items: [["Soup", 1000, [Ben]]] });
  const plain = expense({ paidBy: Anna, among: [Ben], cents: 1000 });
  const bill = itemized({ paidBy: Anna, items: [["Soup", 1000, [Ben]]] });
  const put = (body: object) => anna.send("PUT", group.path(`/expenses/${id}`), body);
  const saved = async () => (await group.state()).expenses[0];
  return {
    group,
    oneLine: {
      "group name": [(text: string) => anna.send("PATCH", group.path("/settings"), { group_name: text }), async () => (await group.state()).settings.group_name],
      member: [
        (text: string) => anna.send("PATCH", group.path(`/members/${Ben}`), { name: text }),
        async () => (await group.state()).members.find((m: { id: string }) => m.id === Ben)!.name,
      ],
      category: [
        (text: string) => anna.send("POST", group.path("/categories"), { label: text, icon: "tag", color: "#71717a" }),
        async () => (await group.state()).categories.at(-1)!.label,
      ],
      description: [(text: string) => put({ ...plain, description: text }), async () => (await saved()).description],
      item: [
        (text: string) => put({ ...bill, bill: { ...bill.bill, items: [{ ...bill.bill.items[0], name: text }] } }),
        async () => (await anna.must("GET", group.path(`/expenses/${id}/bill`))).items[0].name,
      ],
      "payment note": [
        (text: string) => anna.send("POST", group.path("/payments"), { ...payment(Ben, Anna, 100), note: text }),
        async () => (await group.state()).payments[0].note,
      ],
    },
    severalLines: {
      notes: [(text: string) => put({ ...plain, notes: text }), async () => (await saved()).notes],
      comment: [
        (text: string) => anna.send("POST", group.path(`/expenses/${id}/comments`), { body: text }),
        async () => (await anna.must("GET", group.path(`/expenses/${id}/comments`))).at(-1).body,
      ],
    },
  } as {
    group: typeof group;
    oneLine: Record<string, [(text: string) => ReturnType<typeof anna.send>, () => Promise<string | null>]>;
    severalLines: Record<string, [(text: string) => ReturnType<typeof anna.send>, () => Promise<string | null>]>;
  };
}

describe("text with something in it that can't be stored or seen", () => {
  test("is saved without that", async () => {
    const { oneLine, severalLines } = await fields();
    for (const [name, [send, read]] of Object.entries({ ...oneLine, ...severalLines })) {
      const isLine = name in oneLine;
      for (const [text, kept] of [
        ["\u0000Red\u0000 wine\u0007 ", "Red wine"],
        ["Half \ud83c an emoji \udf77", "Half \ufffd an emoji \ufffd"],
        ["Zoë 🍷 👩‍👩‍👧 نبيذ", "Zoë 🍷 👩‍👩‍👧 نبيذ"],
        ["Two\r\nlines\tor so", isLine ? "Two lines or so" : "Two\nlines\tor so"],
      ]) {
        const reply = await send(text);
        expect([reply.status, reply.data.error], `${name}: ${JSON.stringify(text)}`).toEqual([200, undefined]);
        expect(await read(), name).toBe(kept);
      }
    }
  });

  test("and nothing else in it is no text at all", async () => {
    const { oneLine, severalLines } = await fields();
    const reasons: Record<string, string | null> = {
      "group name": "Group name is required.",
      member: "Name is required.",
      category: "Name is required.",
      description: "Description is required.",
      item: "Item 1: say what it is.",
      comment: "Comment is required.",
      "payment note": null,
      notes: null,
    };
    for (const [name, [send, read]] of Object.entries({ ...oneLine, ...severalLines })) {
      for (const text of ["\u0000", "\u200b", " \u2060\ufeff\u00ad ", "\u3164", "\u202e\u2800\u0007"]) {
        const reply = await send(text);
        expect([reply.status, reply.data.error], `${name}: ${JSON.stringify(text)}`).toEqual(reasons[name] ? [400, reasons[name]] : [200, undefined]);
        if (!reasons[name]) expect(await read(), name).toBeNull();
      }
    }
  });
});
