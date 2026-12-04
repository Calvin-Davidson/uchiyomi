/** JSON preserves commas within names; plain comma-separated links remain convenient to type. */
export function readMetadataFilter(raw: string | null): string[] {
  if (!raw) return [];
  let values: unknown[] = raw.split(',');
  if (raw.startsWith('[')) {
    try { const parsed = JSON.parse(raw); if (Array.isArray(parsed)) values = parsed; } catch { return []; }
  }
  const seen = new Set<string>();
  return values.filter((v): v is string => typeof v === 'string').map((v) => v.trim()).filter((v) => {
    const key = v.toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export const writeMetadataFilter = (values: string[]): string => values.length ? JSON.stringify(values) : '';

export function metadataHref(kind: 'tags' | 'characters', value: string): string {
  return `/library?${new URLSearchParams({ [kind]: writeMetadataFilter([value]) })}`;
}
