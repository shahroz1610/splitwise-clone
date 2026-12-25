import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { cleanImage } from "../src/lib/image-file";
import { askAboutReceipt, type Effort } from "../src/lib/server/openrouter";
import { readReceipt } from "../src/lib/server/receipt";
import type { Scan } from "../src/lib/types";
import { main, SetupError } from "./local-stack";

// Reads photos of receipts with the real service, the way the app does, to see how well and how fast that works and what it costs. This sends them to
// OpenRouter and is paid with the key in .env.local, without the app's limits. If there's a receipt.json next to receipt.png, with the `currency` of the
// group and the `scan` that should come out, it says what's different.

const USAGE = "Usage: bun run try-scan [--currency EUR] [--effort none|low] photo.jpg…";

/** What differs from the result that's expected, one line for each. */
function differences(scan: Scan, expected: Partial<Scan>) {
  return (Object.keys(expected) as (keyof Scan)[]).flatMap((field) => {
    const [is, should] = [scan[field], expected[field]].map((value) => JSON.stringify(value));
    return is === should ? [] : [`  ${field} should be ${should}`];
  });
}

await main(async () => {
  const { values, positionals: files } = parseArgs({
    args: process.argv.slice(2),
    options: { currency: { type: "string", default: "EUR" }, effort: { type: "string" } },
    allowPositionals: true,
  });
  const { effort } = values;
  if (!files.length || (effort && effort !== "none" && effort !== "low")) throw new SetupError(USAGE);
  const key = process.env.OPENROUTER_API_KEY?.trim();
  if (!key) throw new SetupError("Put OPENROUTER_API_KEY in .env.local first.");

  const total = { cost: 0, right: 0, compared: 0 };
  for (const file of files) {
    const image = existsSync(file) && cleanImage(await Bun.file(file).bytes());
    if (!image) throw new SetupError(`${file} isn't a JPEG, PNG or WebP photo.`);
    const answerFile = Bun.file(file.replace(/\.\w+$/, ".json"));
    const expected: { currency?: string; scan?: Partial<Scan> } = (await answerFile.exists()) ? await answerFile.json() : {};

    const started = performance.now();
    const reading = await askAboutReceipt(image, key, { claim: async () => null, effort: effort as Effort | undefined });
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    total.cost += reading.cost;
    console.log(`\n${file}: ${seconds} s, $${reading.cost.toFixed(5)}`);
    const result = "failure" in reading ? null : readReceipt(reading.answer, expected.currency ?? values.currency);
    if ("failure" in reading) console.log(`  failed: ${reading.failure.reason}, ${reading.failure.detail.replaceAll(key, "<key>")}`);
    else console.log(result?.ok ? JSON.stringify(result.scan, null, 2) : `  ${result?.error}`);
    if (expected.scan) {
      const wrong = result?.ok ? differences(result.scan, expected.scan) : ["  nothing was filled in"];
      console.log(wrong.length ? `NOT as expected:\n${wrong.join("\n")}` : "As expected.");
      total.compared++;
      if (!wrong.length) total.right++;
    }
  }
  console.log(`\n$${total.cost.toFixed(5)} in total${total.compared ? `, ${total.right} of ${total.compared} as expected` : ""}.`);
  return 0;
});
