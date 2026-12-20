export interface TextDiffPart { text: string; changed: boolean }

const tokenize = (text: string) => text.match(/\p{Script=Han}|[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu) ?? [];
const parts = (tokens: string[], changed: boolean[]): TextDiffPart[] => {
  const result: TextDiffPart[] = [];
  tokens.forEach((text, index) => {
    const previous = result.at(-1);
    if (previous?.changed === changed[index]) previous.text += text;
    else result.push({ text, changed: changed[index] });
  });
  return result;
};

/** Exact wording comparison, not a semantic verdict. Bound work for large raw payloads. */
export function preservationTextDiff(before: string, after: string) {
  const a = tokenize(before), b = tokenize(after);
  const removed = a.map(() => false), added = b.map(() => false);
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const n = endA - start, m = endB - start;
  const coarse = n * m > 2_000_000;
  if (coarse) {
    removed.fill(true, start, endA);
    added.fill(true, start, endB);
  } else {
    const width = m + 1;
    const table = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] = a[start + i] === b[start + j]
        ? 1 + table[(i + 1) * width + j + 1]
        : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (a[start + i] === b[start + j]) { i++; j++; }
      else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) removed[start + i++] = true;
      else added[start + j++] = true;
    }
    while (i < n) removed[start + i++] = true;
    while (j < m) added[start + j++] = true;
  }
  return { before: parts(a, removed), after: parts(b, added), coarse, identical: before === after };
}
