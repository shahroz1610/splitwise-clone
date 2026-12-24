import { describe, expect, test } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import { MAX_PHOTO_BYTES } from "../../src/lib/photos";
import { BASE_URL } from "../support/app";
import { groupRows, sql, untilWaitingFor } from "../support/database";
import { expense, NO_SUCH_ID, newGroup, newUser, PASSWORD, payment, stack } from "../support/fixtures";
import { EXIF, JPEG, PNG, pngChunk, REAL_JPEGS, SECRET, vp8, webp, withChunks, withSegments } from "../support/images";

const file = (bytes: Uint8Array, type = "image/png") => new Blob([new Uint8Array(bytes)], { type });
/** Straight to Storage, as the server. */
const files = createClient(stack.apiUrl, stack.serviceRoleKey).storage.from("receipts");

async function dinner() {
  const anna = await newUser("Anna");
  const group = await newGroup(anna, { people: ["Ben"] });
  const id = await group.addExpense({ paidBy: group.people.Anna, among: [group.people.Ben] });
  const path = group.path(`/expenses/${id}/photos`);
  const put = (body: unknown = file(PNG), photo: string = crypto.randomUUID()) => anna.send("PUT", `${path}/${photo}`, body);
  const add = async (body = file(PNG)): Promise<string> => {
    const reply = await put(body);
    expect(reply.status, reply.text).toBe(200);
    return reply.data.id;
  };
  const photos = async () => (await group.state()).photos[id] ?? [];
  /** The photos that the files stored for this expense belong to, or the name of the file if there's none. */
  const stored = async () => {
    const rows = await sql`
      select coalesce(p.id::text, split_part(o.name, '/', 3)) as id
        from storage.objects o left join receipt_photos p on o.name = p.group_id || '/' || p.expense_id || '/' || p.file
       where o.bucket_id = 'receipts' and starts_with(o.name, ${`${group.id}/${id}/`}) order by o.created_at`;
    return rows.map((r: { id: string }) => r.id) as string[];
  };
  /** Where the file of a photo is. */
  const fileOf = async (photo: string): Promise<string> => `${group.id}/${id}/${(await sql`select file from receipt_photos where expense_id = ${id} and id = ${photo}`)[0].file}`;
  return { anna, group, id, path, put, add, photos, stored, fileOf };
}

describe("a photo of a receipt", () => {
  test("can be added and seen by everyone in the group, and removed again with its file", async () => {
    const { anna, group, id, path, add, photos, stored } = await dinner();
    const ben = await newUser("Ben");
    await group.join(ben, "Ben");
    expect((await group.state()).photos).toEqual({});
    const [one, two] = [await add(), (await ben.must("PUT", `${path}/${crypto.randomUUID()}`, file(JPEG, "image/jpeg"))).id];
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
      [webp(["VP8 ", vp8(2, 2)], ["EXIF", SECRET]), webp(["VP8 ", vp8(2, 2)])],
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
      const reply = await anna.send("PUT", `${path}/${NO_SUCH_ID}`, body);
      expect([reply.status, reply.data]).toEqual([415, { error: "Only JPEG, PNG and WebP photos can be added." }]);
    }
    expect(await groupRows(group.id)).toEqual(before);
    expect(await stored()).toEqual([]);
  });

  test("can be 4 MB at most, even if the sender doesn't say how big it is", async () => {
    const { anna, path, put, add, stored } = await dinner();
    const sized = (size: number) => withChunks(PNG, pngChunk("sBIT", "x".repeat(size - PNG.length - 12)));
    expect(sized(MAX_PHOTO_BYTES).length).toBe(MAX_PHOTO_BYTES);
    const id = await add(file(sized(MAX_PHOTO_BYTES)));
    expect((await anna.send("GET", `${path}/${id}`)).bytes.length).toBe(MAX_PHOTO_BYTES);
    const tooBig = sized(MAX_PHOTO_BYTES + 1);
    expect((await put(file(tooBig))).status).toBe(413);
    const pieces = new ReadableStream({
      start(controller) {
        for (let at = 0; at < tooBig.length; at += 500_000) controller.enqueue(new Uint8Array(tooBig.subarray(at, at + 500_000)));
        controller.close();
      },
    });
    const cookie = [...anna.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    const res = await fetch(`${BASE_URL}${path}/${NO_SUCH_ID}`, { method: "PUT", headers: { cookie, "content-type": "image/png" }, body: pieces });
    expect(res.status).toBe(413);
    expect(await stored()).toEqual([id]);
  });

  test("can't be so big when it's opened that it freezes a phone, however small the file is", async () => {
    const { group, put, add, stored } = await dinner();
    const before = await groupRows(group.id);
    const jpeg = (width: number, height: number) => {
      const bytes = Buffer.from(REAL_JPEGS.progressive);
      const frame = bytes.indexOf(Buffer.from([0xff, 0xc2]));
      bytes.writeUInt16BE(height, frame + 5);
      bytes.writeUInt16BE(width, frame + 7);
      return bytes;
    };
    const png = (width: number, height: number) => {
      const size = Buffer.alloc(8);
      size.writeUInt32BE(width);
      size.writeUInt32BE(height, 4);
      return Buffer.concat([PNG.subarray(0, 8), pngChunk("IHDR", `${size.toString("latin1")}\x08\x02\0\0\0`), PNG.subarray(33)]);
    };
    for (const [bytes, size] of [
      [jpeg(65535, 65535), "65535 × 65535"],
      [png(50_000, 50_000), "50000 × 50000"],
      [webp(["VP8 ", vp8(16383, 16383)]), "16383 × 16383"],
      [jpeg(8001, 10), "8001 × 10"],
      [jpeg(10, 8001), "10 × 8001"],
      [jpeg(5001, 5000), "5001 × 5000"],
    ] as const) {
      const reply = await put(file(bytes));
      expect([reply.status, reply.data]).toEqual([
        413,
        { error: `This photo has too many pixels (${size}). It can have up to 25 megapixels, and 8,000 pixels on its longest side.` },
      ]);
    }
    expect(await groupRows(group.id)).toEqual(before);
    expect(await stored()).toEqual([]);
    for (const [width, height] of [
      [5000, 5000],
      [8000, 3125],
    ])
      await add(file(jpeg(width, height)));
  });

  test("is gone while its expense is deleted, and back when that's restored", async () => {
    const { anna, group, id, path, add, photos, stored } = await dinner();
    const photo = await add();
    await anna.must("DELETE", group.path(`/expenses/${id}`));
    const before = await groupRows(group.id);
    for (const [method, to, body] of [
      ["GET", `${path}/${photo}`],
      ["DELETE", `${path}/${photo}`],
      ["PUT", `${path}/${NO_SUCH_ID}`, file(PNG)],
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

describe("ids in capitals, which the database takes for the same ones", () => {
  test("are refused everywhere, so that no file ends up under another name", async () => {
    const { anna, group, id, path, add, photos, stored } = await dinner();
    const { Anna, Ben } = group.people;
    const photo = await add();
    const [paid, comment] = [await group.addPayment(Ben, Anna, 100), (await anna.must("POST", group.path(`/expenses/${id}/comments`), { body: "Hi" })).id];
    const before = await groupRows(group.id);
    const up = (text: string) => text.toUpperCase();
    const inGroup = (rest: string) => `/api/groups/${up(group.id)}${rest}`;
    const [e, theExpense] = [`/expenses/${up(id)}`, expense({ paidBy: Anna, among: [Ben] })];
    const attempts: [method: string, path: string, body: unknown, status: number][] = [
      ["GET", inGroup("/state"), undefined, 404],
      ["PUT", inGroup(`/expenses/${id}/photos/${NO_SUCH_ID}`), file(PNG), 404],
      ["GET", inGroup(`/expenses/${id}/photos/${photo}`), undefined, 404],
      ["PUT", group.path(`${e}/photos/${NO_SUCH_ID}`), file(PNG), 404],
      ["PUT", `${path}/${up(crypto.randomUUID())}`, file(PNG), 404],
      ["GET", group.path(`${e}/photos/${photo}`), undefined, 404],
      ["GET", `${path}/${up(photo)}`, undefined, 404],
      ["DELETE", `${path}/${up(photo)}`, undefined, 404],
      ["PUT", group.path(e), theExpense, 404],
      ["DELETE", group.path(e), undefined, 404],
      ["GET", group.path(`${e}/comments`), undefined, 404],
      ["POST", group.path(`${e}/comments`), { body: "Hi" }, 404],
      ["DELETE", group.path(`/expenses/${id}/comments/${up(comment)}`), undefined, 404],
      ["PATCH", group.path(`/payments/${up(paid)}`), payment(Ben, Anna), 404],
      ["DELETE", group.path(`/payments/${up(paid)}`), undefined, 404],
      ["PATCH", group.path(`/members/${up(Ben)}`), { name: "Changed" }, 404],
      ["DELETE", group.path(`/members/${up(Ben)}`), undefined, 404],
      ["POST", group.path("/expenses"), expense({ paidBy: up(Anna), among: [Ben] }), 400],
      ["POST", group.path("/expenses"), expense({ paidBy: Anna, among: [up(Ben)] }), 400],
      ["POST", group.path("/payments"), payment(up(Ben), Anna), 400],
      ["POST", group.path("/payments"), payment(Ben, up(Anna)), 400],
      ["PATCH", group.path("/settings"), { default_split: { split_type: "equal", entries: [{ member_id: up(Ben) }] } }, 400],
    ];
    const answers = await Promise.all(attempts.map(async ([method, to, body]) => (await anna.send(method, to, body)).status));
    expect(attempts.map(([method, to], i) => [method, to, answers[i]])).toEqual(attempts.map(([method, to, , status]) => [method, to, status]));
    const ben = await newUser("Ben");
    expect((await ben.send("POST", "/api/join", { code: await group.inviteCode(), member_id: up(Ben) })).status).toBe(400);
    expect(await groupRows(group.id)).toEqual(before);
    expect(await photos()).toEqual([photo]);
    expect(await stored()).toHaveLength(1);
    expect([...(await sql`select 1 from storage.objects where bucket_id = 'receipts' and starts_with(lower(name), ${group.id}) and lower(name) <> name`)]).toEqual([]);
  });

  test("a file in use is never cleaned up, however its name is written", async () => {
    const { group, id, add } = await dinner();
    await add();
    const [{ name }] = await sql`select name from storage.objects where bucket_id = 'receipts' and starts_with(name, ${group.id})`;
    for (const written of [name, name.toUpperCase(), `${group.id.toUpperCase()}/${id}/${name.split("/")[2]}`]) {
      const listed = await sql.begin(async (tx) => {
        await tx`update storage.objects set name = ${written}, created_at = now() - interval '1 day' where bucket_id = 'receipts' and name = ${name}`;
        const [{ files }] = await tx`select unused_receipt_files() as files`;
        await tx`update storage.objects set name = ${name} where bucket_id = 'receipts' and name = ${written}`;
        return files as string[];
      });
      expect(listed).not.toContain(written);
    }
  });
});

describe("sending a photo again, because the answer to the first time got lost", () => {
  test("doesn't add it twice, not even when both arrive at once or the expense is full", async () => {
    const { anna, group, path, put, add, photos, stored } = await dinner();
    const id = crypto.randomUUID();
    const together = await Promise.all([put(file(PNG), id), put(file(PNG), id), put(file(PNG), id)]);
    expect(together.map((r) => [r.status, r.data])).toEqual(Array(3).fill([200, { id }]));
    expect(await photos()).toEqual([id]);
    expect(await stored()).toEqual([id]);
    const others = [await add(), await add(), await add(), await add()];
    const before = await groupRows(group.id);
    // Even if it's another picture: what's there stays.
    const again = await put(file(JPEG), id);
    expect([again.status, again.data]).toEqual([200, { id }]);
    expect(await groupRows(group.id)).toEqual(before);
    expect((await stored()).toSorted()).toEqual([id, ...others].toSorted());
    expect(Buffer.from((await anna.send("GET", `${path}/${id}`)).bytes)).toEqual(PNG);
  });

  test("leaves a photo with the same id on another expense or in another group alone", async () => {
    const theirs = await dinner();
    const photo = await theirs.add();
    const before = await groupRows(theirs.group.id);
    const mine = await dinner();
    const other = `${mine.group.path(`/expenses/${await mine.group.addExpense({ paidBy: mine.group.people.Anna, among: [mine.group.people.Ben] })}`)}/photos/${photo}`;
    // It says nothing about the other one, and works like any other id.
    for (const path of [`${mine.path}/${photo}`, other]) {
      expect((await mine.anna.send("PUT", path, file(JPEG))).data).toEqual({ id: photo });
      expect(Buffer.from((await mine.anna.send("GET", path)).bytes)).toEqual(JPEG);
    }
    await mine.anna.must("DELETE", other);
    expect((await mine.anna.send("GET", `${mine.path}/${photo}`)).status).toBe(200);
    expect(await groupRows(theirs.group.id)).toEqual(before);
    expect(await theirs.stored()).toEqual([photo]);
    expect(Buffer.from((await theirs.anna.send("GET", `${theirs.path}/${photo}`)).bytes)).toEqual(PNG);
  });
});

test("the same call to the database twice says the photo was added both times, because its file is in use", async () => {
  const { group, id, photos } = await dinner();
  const [photo, file] = [crypto.randomUUID(), crypto.randomUUID()];
  const add = async (as: string) => (await sql`select add_receipt_photo(${group.id}, ${id}, ${photo}, ${as}, 'image/png', 'Anna') as done`)[0].done;
  expect([await add(file), await add(file), await add(crypto.randomUUID())]).toEqual(["added", "added", "repeated"]);
  expect(await photos()).toEqual([photo]);
  expect((await group.state()).activity.filter((a) => a.kind === "photo_added")).toHaveLength(1);
});

describe("five photos per expense", () => {
  test("also when more are added at the same time, and the rest leaves no files behind", async () => {
    const { anna, path, put, add, photos, stored } = await dinner();
    const replies = await Promise.all(Array.from({ length: 8 }, () => put()));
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
      sql`insert into receipt_photos (id, group_id, expense_id, slot, file, content_type) values (gen_random_uuid(), ${group.id}, ${id}, ${slot}, gen_random_uuid(), 'image/png')`;
    for (const slot of [1, 2, 3, 4, 5]) await insert(slot);
    expect(insert(5).execute()).rejects.toThrow("receipt_photos_expense_id_slot_key");
    expect(insert(6).execute()).rejects.toThrow("receipt_photos_slot_check");
  });
});

describe("when something goes wrong halfway", () => {
  test("a photo sent while the expense is being deleted is refused, and its file deleted", async () => {
    const { group, id, put, stored } = await dinner();
    const { reply } = await sql.begin(async (tx) => {
      await tx`select set_deleted(${group.id}, ${id}, null, true, 'Ben', 'Deleted it')`;
      const reply = put();
      await untilWaitingFor(tx);
      return { reply };
    });
    expect((await reply).status).toBe(404);
    expect(await stored()).toEqual([]);
    expect((await groupRows(group.id)).photos).toBeNull();
  });

  test("files that no photo refers to are deleted after an hour, and no others", async () => {
    const { group, id, add, photos, stored, fileOf } = await dinner();
    const kept = await add();
    const [old, recent] = [crypto.randomUUID(), crypto.randomUUID()];
    for (const name of [old, recent]) expect((await files.upload(`${group.id}/${id}/${name}`, PNG, { contentType: "image/png" })).error).toBeNull();
    for (const name of [`${group.id}/${id}/${old}`, await fileOf(kept)]) await sql`update storage.objects set created_at = now() - interval '61 minutes' where name = ${name}`;
    const next = await add();
    // It happens after the answer.
    for (const deadline = Date.now() + 5000; Date.now() < deadline && (await stored()).includes(old); ) await Bun.sleep(50);
    expect((await stored()).toSorted()).toEqual([kept, recent, next].toSorted());
    expect(await photos()).toEqual([kept, next]);
  });

  test("a photo whose file is missing says so, and can still be removed", async () => {
    const { anna, path, add, photos, fileOf } = await dinner();
    const photo = await add();
    await files.remove([await fileOf(photo)]);
    const reply = await anna.send("GET", `${path}/${photo}`);
    expect([reply.status, reply.data]).toEqual([502, { error: "The photo couldn't be loaded. Try again." }]);
    await anna.must("DELETE", `${path}/${photo}`);
    expect(await photos()).toEqual([]);
  });
});

test("Storage gives nothing to the public key, signed in or not", async () => {
  const { anna, group, id, add, stored, fileOf } = await dinner();
  const photo = await add();
  const folder = `${group.id}/${id}`;
  const path = await fileOf(photo);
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
