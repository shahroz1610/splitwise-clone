import { describe, expect, test } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import { MAX_PHOTO_BYTES } from "../../src/lib/photos";
import { BASE_URL } from "../support/app";
import { groupRows, sql, untilWaitingFor } from "../support/database";
import { NO_SUCH_ID, newGroup, newUser, PASSWORD, stack } from "../support/fixtures";
import { EXIF, JPEG, PNG, pngChunk, SECRET, webp, withChunks, withSegments } from "../support/images";

const file = (bytes: Uint8Array, type = "image/png") => new Blob([new Uint8Array(bytes)], { type });
/** Straight to Storage, as the server. */
const files = createClient(stack.apiUrl, stack.serviceRoleKey).storage.from("receipts");

async function dinner() {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { people: ["Ben"] });
  const id = await group.addExpense({ paidBy: group.people.Anna, among: [group.people.Ben] });
  const path = group.path(`/expenses/${id}/photos`);
  const add = async (body = file(PNG)): Promise<string> => (await anna.must("POST", path, body)).id;
  const photos = async () => (await group.state()).photos[id] ?? [];
  /** Names of the files stored for this expense. */
  const stored = async () =>
    (await sql`select split_part(name, '/', 3) as id from storage.objects where bucket_id = 'receipts' and starts_with(name, ${`${group.id}/${id}/`}) order by created_at`).map(
      (r: { id: string }) => r.id,
    );
  return { anna, group, id, path, add, photos, stored };
}

describe("a photo of a receipt", () => {
  test("can be added and seen by everyone in the group, and removed again with its file", async () => {
    const { anna, group, id, path, add, photos, stored } = await dinner();
    const ben = await newUser("Ben");
    await group.join(ben, "Ben");
    expect((await group.state()).photos).toEqual({});
    const [one, two] = [await add(), (await ben.must("POST", path, file(JPEG, "image/jpeg"))).id];
    expect(await photos()).toEqual([one, two]);
    expect(await stored()).toEqual([one, two]);
    const seen = await ben.send("GET", `${path}/${one}`);
    expect([seen.status, Buffer.from(seen.bytes)]).toEqual([200, PNG]);

    await ben.must("DELETE", `${path}/${one}`);
    expect(await photos()).toEqual([two]);
    expect(await stored()).toEqual([two]);
    for (const method of ["GET", "DELETE"]) expect((await anna.send(method, `${path}/${one}`)).data).toEqual({ error: "Photo not found." });
    const { activity } = await group.state();
    expect(activity.slice(0, 3).map((a) => [a.kind, a.message, a.actor_name])).toEqual([
      ["photo_removed", "Removed a photo from “Dinner”", "Ben"],
      ["photo_added", "Added a photo to “Dinner”", "Ben"],
      ["photo_added", "Added a photo to “Dinner”", "Anna"],
    ]);
    const linked = await sql`select distinct expense_id from activity where group_id = ${group.id} and kind like 'photo%'`;
    expect([...linked]).toEqual([{ expense_id: id }]);
  });

  test("is sent as nothing but a picture, and never kept by the browser", async () => {
    const { anna, group, path, add } = await dinner();
    // What the sender says it is doesn't count.
    const id = await add(file(JPEG, "text/html"));
    const { headers } = await anna.send("GET", `${path}/${id}`);
    expect(Object.fromEntries(["content-type", "x-content-type-options", "content-disposition", "cache-control"].map((h) => [h, headers.get(h)]))).toEqual({
      "content-type": "image/jpeg",
      "x-content-type-options": "nosniff",
      "content-disposition": "inline",
      "cache-control": "private, no-store",
    });
    expect((await anna.send("GET", group.path("/state"))).text).not.toContain("receipts");
    await anna.must("POST", "/auth/signout");
    expect((await anna.send("GET", `${path}/${id}`)).status).toBe(401);
  });

  test("loses where it was taken", async () => {
    const { anna, path, add } = await dinner();
    for (const [dirty, clean] of [
      [withSegments(JPEG, EXIF), JPEG],
      [withChunks(PNG, pngChunk("eXIf", SECRET), pngChunk("tEXt", SECRET)), PNG],
      [webp(["VP8 ", "ab"], ["EXIF", SECRET]), webp(["VP8 ", "ab"])],
    ]) {
      const id = await add(file(dirty));
      expect(Buffer.from((await anna.send("GET", `${path}/${id}`)).bytes)).toEqual(clean);
    }
  });

  test("has to be a picture, whatever it's called", async () => {
    const { anna, group, path, stored } = await dinner();
    const before = await groupRows(group.id);
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    for (const body of [
      file(svg, "image/svg+xml"),
      file(svg),
      file(Buffer.from("<html>")),
      file(Buffer.from("GIF89a")),
      file(JPEG.subarray(0, 40), "image/jpeg"),
      file(new Uint8Array()),
      {},
      undefined,
    ]) {
      const reply = await anna.send("POST", path, body);
      expect([reply.status, reply.data]).toEqual([415, { error: "Only JPEG, PNG and WebP photos can be added." }]);
    }
    expect(await groupRows(group.id)).toEqual(before);
    expect(await stored()).toEqual([]);
  });

  test("can be 4 MB at most, even if the sender doesn't say how big it is", async () => {
    const { anna, path, add, stored } = await dinner();
    const sized = (size: number) => withChunks(PNG, pngChunk("sBIT", "x".repeat(size - PNG.length - 12)));
    expect(sized(MAX_PHOTO_BYTES).length).toBe(MAX_PHOTO_BYTES);
    const id = await add(file(sized(MAX_PHOTO_BYTES)));
    expect((await anna.send("GET", `${path}/${id}`)).bytes.length).toBe(MAX_PHOTO_BYTES);
    const tooBig = sized(MAX_PHOTO_BYTES + 1);
    expect((await anna.send("POST", path, file(tooBig))).status).toBe(413);
    const pieces = new ReadableStream({
      start(controller) {
        for (let at = 0; at < tooBig.length; at += 500_000) controller.enqueue(new Uint8Array(tooBig.subarray(at, at + 500_000)));
        controller.close();
      },
    });
    const cookie = [...anna.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    const res = await fetch(BASE_URL + path, { method: "POST", headers: { cookie, "content-type": "image/png" }, body: pieces });
    expect(res.status).toBe(413);
    expect(await stored()).toEqual([id]);
  });

  test("is gone while its expense is deleted, and back when that's restored", async () => {
    const { anna, group, id, path, add, photos, stored } = await dinner();
    const photo = await add();
    await anna.must("DELETE", group.path(`/expenses/${id}`));
    const before = await groupRows(group.id);
    for (const [method, to, body] of [
      ["GET", `${path}/${photo}`],
      ["DELETE", `${path}/${photo}`],
      ["POST", path, file(PNG)],
    ] as const) {
      expect((await anna.send(method, to, body)).status, method).toBe(404);
    }
    expect(await groupRows(group.id)).toEqual(before);
    expect(await stored()).toEqual([photo]);
    await anna.must("POST", group.path(`/activity/${(await group.state()).activity[0].id}/restore`));
    expect(await photos()).toEqual([photo]);
    expect((await anna.send("GET", `${path}/${photo}`)).status).toBe(200);
  });
});

describe("five photos per expense", () => {
  test("also when more are added at the same time, and the rest leaves no files behind", async () => {
    const { anna, path, add, photos, stored } = await dinner();
    const replies = await Promise.all(Array.from({ length: 8 }, () => anna.send("POST", path, file(PNG))));
    expect(replies.map((r) => r.status).toSorted()).toEqual([200, 200, 200, 200, 200, 409, 409, 409]);
    expect(replies.find((r) => r.status === 409)!.data).toEqual({ error: "An expense can have up to 5 photos. Remove one first." });
    const five = replies.filter((r) => r.status === 200).map((r) => r.data.id);
    expect((await photos()).toSorted()).toEqual(five.toSorted());
    expect((await stored()).toSorted()).toEqual(five.toSorted());
    // Removing any of them makes room for one more, which is listed last.
    const [first, ...rest] = await photos();
    await anna.must("DELETE", `${path}/${first}`);
    const last = await add();
    expect(await photos()).toEqual([...rest, last]);
  });

  test("the table itself has no room for a sixth", async () => {
    const { group, id } = await dinner();
    const insert = (slot: number) =>
      sql`insert into receipt_photos (id, group_id, expense_id, slot, content_type) values (gen_random_uuid(), ${group.id}, ${id}, ${slot}, 'image/png')`;
    for (const slot of [1, 2, 3, 4, 5]) await insert(slot);
    expect(insert(5).execute()).rejects.toThrow("receipt_photos_expense_id_slot_key");
    expect(insert(6).execute()).rejects.toThrow("receipt_photos_slot_check");
  });
});

describe("when something goes wrong halfway", () => {
  test("a photo sent while the expense is being deleted is refused, and its file deleted", async () => {
    const { anna, group, id, path, stored } = await dinner();
    const { reply } = await sql.begin(async (tx) => {
      await tx`select set_deleted(${group.id}, ${id}, null, true, 'Ben', 'Deleted it')`;
      const reply = anna.send("POST", path, file(PNG));
      await untilWaitingFor(tx);
      return { reply };
    });
    expect((await reply).status).toBe(404);
    expect(await stored()).toEqual([]);
    expect((await groupRows(group.id)).photos).toBeNull();
  });

  test("files that no photo refers to are deleted after an hour, and no others", async () => {
    const { group, id, add, photos, stored } = await dinner();
    const kept = await add();
    const [old, recent] = [crypto.randomUUID(), crypto.randomUUID()];
    for (const name of [old, recent]) expect((await files.upload(`${group.id}/${id}/${name}`, PNG, { contentType: "image/png" })).error).toBeNull();
    for (const name of [old, kept]) await sql`update storage.objects set created_at = now() - interval '61 minutes' where name = ${`${group.id}/${id}/${name}`}`;
    const next = await add();
    // It happens after the answer.
    for (const deadline = Date.now() + 5000; Date.now() < deadline && (await stored()).includes(old); ) await Bun.sleep(50);
    expect((await stored()).toSorted()).toEqual([kept, recent, next].toSorted());
    expect(await photos()).toEqual([kept, next]);
  });

  test("a photo whose file is missing says so, and can still be removed", async () => {
    const { anna, group, id, path, add, photos } = await dinner();
    const photo = await add();
    await files.remove([`${group.id}/${id}/${photo}`]);
    const reply = await anna.send("GET", `${path}/${photo}`);
    expect([reply.status, reply.data]).toEqual([502, { error: "The photo couldn't be loaded. Try again." }]);
    await anna.must("DELETE", `${path}/${photo}`);
    expect(await photos()).toEqual([]);
  });
});

test("Storage gives nothing to the public key, signed in or not", async () => {
  const { anna, group, id, add, stored } = await dinner();
  const photo = await add();
  const folder = `${group.id}/${id}`;
  const path = `${folder}/${photo}`;
  const [stranger, member] = [0, 1].map(() => createClient(stack.apiUrl, stack.anonKey, { auth: { persistSession: false, autoRefreshToken: false } }));
  const { data } = await member.auth.signInWithPassword({ email: anna.email, password: PASSWORD });
  expect(data.session?.access_token).toBeString();
  expect((await files.list(folder)).data).toHaveLength(1);

  for (const client of [stranger, member]) {
    const receipts = client.storage.from("receipts");
    expect((await receipts.download(path)).error).not.toBeNull();
    expect((await receipts.info(path)).error).not.toBeNull();
    expect((await receipts.createSignedUrl(path, 60)).error).not.toBeNull();
    expect((await receipts.createSignedUploadUrl(`${folder}/${NO_SUCH_ID}`)).error).not.toBeNull();
    expect((await receipts.upload(`${folder}/${NO_SUCH_ID}`, PNG, { contentType: "image/png" })).error).not.toBeNull();
    expect((await receipts.update(path, JPEG, { contentType: "image/jpeg" })).error).not.toBeNull();
    expect((await receipts.move(path, "mine")).error).not.toBeNull();
    // These two answer as if there were nothing.
    expect((await receipts.list(folder)).data ?? []).toEqual([]);
    expect((await receipts.remove([path])).data ?? []).toEqual([]);
    expect((await client.storage.listBuckets()).data ?? []).toEqual([]);
    expect((await client.storage.updateBucket("receipts", { public: true })).error).not.toBeNull();
    expect((await fetch(receipts.getPublicUrl(path).data.publicUrl)).ok).toBe(false);
  }
  expect(await stored()).toEqual([photo]);
  expect(Buffer.from(await (await files.download(path)).data!.arrayBuffer())).toEqual(PNG);
  expect([...(await sql`select public from storage.buckets where id = 'receipts'`)]).toEqual([{ public: false }]);
  expect([...(await sql`select policyname from pg_policies where schemaname = 'storage'`)]).toEqual([]);
});
