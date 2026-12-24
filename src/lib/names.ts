/** "Anna", "Anna and Ben" or "Anna, Ben and Cleo". */
export function joinNames(names: string[]): string {
  return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** The same where there's little room: from three people on it's "Anna and 2 others". */
export function shortNames(names: string[]): string {
  return names.length < 3 ? joinNames(names) : `${names[0]} and ${names.length - 1} others`;
}
