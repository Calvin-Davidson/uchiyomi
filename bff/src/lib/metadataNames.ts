/** A metadata list is a set: keep its first spelling and ignore blanks and repeated names. */
export function normalizeNames(values: readonly string[]): string[] {
  const seen = new Set<string>();
  return values.map((value) => value.trim()).filter((value) => {
    const key = value.toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
