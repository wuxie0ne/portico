export function searchable(text?: string) {
  return (text ?? "").normalize("NFKC").toLowerCase();
}

export function searchTerms(query: string): string[] {
  const text = searchable(query).trim();
  if (!text) return [];
  // Bound the scans per row for a large paste. Keep the entire phrase
  // instead of silently dropping the end of a query that selects a target.
  const terms = text.split(/\s+/, 33);
  return terms.length > 32 ? [text] : [...new Set(terms)];
}

export function matchesSearch(terms: readonly string[], fields: readonly (string | undefined)[]) {
  if (!terms.length) return true;
  const text = searchable(fields.join(" "));
  return terms.every(term => text.includes(term));
}
