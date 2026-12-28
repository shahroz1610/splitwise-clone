import { describe, expect, test } from "bun:test";
import { isUpiId, MAX_UPI_ID, upiIdError, upiLink } from "./upi";

/** What a UPI app gets out of a link. */
function read(link: string | null) {
  const url = new URL(link!);
  expect([url.protocol, url.host, url.pathname, url.hash]).toEqual(["upi:", "pay", "", ""]);
  return [...url.searchParams];
}
const pay = (over: Partial<Parameters<typeof upiLink>[0]> = {}) => upiLink({ upiId: "anna@examplebank", name: "Anna", cents: 12345, note: "", ...over });

describe("a UPI ID", () => {
  test.each(["anna@examplebank", "anna.b-c_d@examplebank", "9876500000@examplebank", "98765__210@upi", "Anna@BANK", "ab@s2b", `${"a".repeat(MAX_UPI_ID - 4)}@upi`])(
    "%s is one",
    (id) => {
      expect(isUpiId(id)).toBe(true);
      expect(upiIdError(id)).toBeNull();
    },
  );

  test.each([
    ...[
      "",
      "anna",
      "@examplebank",
      "a@upi",
      "anna@",
      "anna@b",
      "anna@1bank",
      "anna@@bank",
      "anna@bank@bank",
      "anna @bank",
      " anna@bank",
      "anna@bank ",
      "anna@bank\n",
      "anna@ba nk",
    ],
    ...["anna@bank&am=1", "anna@bank?x", "anna&pa=eve@bank", "anna#@bank", "anna%40x@bank", "anna=1@bank", "anna/x@bank", "javascript:x@bank", "https://x@bank", "ánna@bank"],
    ...["\u202eanna@bank", "anna\u200b@bank", "anna@bänk", `${"a".repeat(MAX_UPI_ID - 3)}@upi`, "anna@example.com"],
  ])("%j isn't", (id) => {
    expect(isUpiId(id)).toBe(false);
    expect(upiIdError(id)).toBeString();
    expect(pay({ upiId: id })).toBeNull();
  });

  test("nor is something that isn't text", () => {
    for (const value of [null, undefined, 5, ["anna@bank"], { toString: () => "anna@bank" }]) expect(isUpiId(value)).toBe(false);
  });

  test("the usual mistakes are named", () => {
    expect(upiIdError("anna@example.com")).toContain("email address");
    expect(upiIdError("+91 98765 00000")).toContain("only a number");
  });
});

describe("the link", () => {
  test("has the ID, name, amount, currency and note", () => {
    expect(pay({ name: "Anna B", note: "Goa trip" })).toBe("upi://pay?pa=anna@examplebank&pn=Anna%20B&am=123.45&cu=INR&tn=Goa%20trip");
    expect(pay()).toBe("upi://pay?pa=anna@examplebank&pn=Anna&am=123.45&cu=INR");
  });

  test.each([
    [1, "0.01"],
    [10, "0.10"],
    [99, "0.99"],
    [100, "1.00"],
    [101, "1.01"],
    [115, "1.15"],
    [100_000_00, "100000.00"],
    [123_456_789_01, "123456789.01"],
    [1e13, "100000000000.00"],
    [1e13 - 1, "99999999999.99"],
  ])("has %d paise as %s", (cents, am) => {
    expect(read(pay({ cents }))).toContainEqual(["am", am]);
  });

  test.each([0, -1, NaN, Infinity, 1.5, 2 ** 53])("there's none for %d paise", (cents) => {
    expect(pay({ cents })).toBeNull();
  });

  test.each([
    "Eve&pa=eve@bank",
    "x&am=1.00&am=99999",
    "x?pa=eve@bank#frag",
    "100% = 5 + 5; a/b\\c",
    "%26pa%3Deve@bank",
    "line\nbreak\ttab\0null",
    "javascript:alert(1)",
    "“quotes” 'single' <b>",
    "\ud800 half",
    "\u202egnp",
  ])("nothing in the name or note %j adds to it", (text) => {
    const params = read(pay({ name: text, note: text }));
    expect(params.map(([key]) => key)).toEqual(["pa", "pn", "am", "cu", "tn"]);
    expect(params[0][1]).toBe("anna@examplebank");
    expect(params[2][1]).toBe("123.45");
    // Whatever way an app takes it apart.
    const link = pay({ name: text, note: text })!;
    expect(link).toMatch(/^upi:\/\/pay\?pa=anna@examplebank&pn=[\w.%~-]+&am=123\.45&cu=INR&tn=[\w.%~-]+$/);
    expect(decodeURIComponent(link).split("&")).toHaveLength(5);
  });

  test("keeps letters of any script, and leaves out what apps may refuse", () => {
    expect(read(pay({ name: "अनीता राव", note: "Café 🍕 & drinks, May 3." }))).toEqual([
      ["pa", "anna@examplebank"],
      ["pn", "अनीता राव"],
      ["am", "123.45"],
      ["cu", "INR"],
      ["tn", "Café drinks May 3."],
    ]);
  });

  test("always has a name, and none of its texts is too long or cut in the middle of a letter", () => {
    expect(read(pay({ name: "🎉" }))[1]).toEqual(["pn", "anna@examplebank"]);
    const [, [, name], , , [, note]] = read(pay({ name: "a".repeat(60), note: "𝒳".repeat(300) }));
    expect([name, note]).toEqual(["a".repeat(50), "𝒳".repeat(50)]);
  });
});
