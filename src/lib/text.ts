/** Text in one line, without anything that can't be stored or seen. */
export const oneLine = (s: string) =>
  s
    .toWellFormed()
    .normalize("NFC")
    .replace(/[\p{Cc}\s]+/gu, " ")
    .trim();

/** The same for text that can have several lines, which keeps those and its spaces. It's never compared, so accents stay the way they were typed. */
export const severalLines = (s: string) =>
  s
    .toWellFormed()
    .replace(/\r\n?|[\u0085\u2028\u2029]/g, "\n")
    .replace(/[^\P{Cc}\n\t]/gu, "")
    .trim();

/** Whether there's anything to see in it. Some characters are blank or have no width, although they aren't spaces. */
export const isVisible = (s: string) => /[^\p{Cc}\p{Cf}\p{Z}\p{Default_Ignorable_Code_Point}\s\u2800]/u.test(s);
