/**
 * Order items for a display section.
 *
 * `shuffle` returns a fresh random order on every call (used by the homepage
 * "Explore By Collections" section); `limit` caps how many items are shown.
 * The original array is never mutated.
 */
export function orderForDisplay<T>(
  items: T[],
  { shuffle = false, limit }: { shuffle?: boolean; limit?: number } = {},
): T[] {
  const ordered = shuffle ? shuffleArray(items) : items;
  return limit ? ordered.slice(0, limit) : ordered;
}

/** Match directory eligibility before sampling across all collection types. */
export function selectHomepageCollections<T extends { itemCount: number }>(items: T[], limit: number): T[] {
  return orderForDisplay(items.filter((item) => item.itemCount > 0), { shuffle: true, limit });
}

/** Fisher-Yates over a copy, so every permutation is equally likely. */
function shuffleArray<T>(items: T[]): T[] {
  const shuffled = [...items];
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}
