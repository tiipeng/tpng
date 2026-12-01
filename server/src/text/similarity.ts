/**
 * The similarity of two texts as Python's difflib.SequenceMatcher(None, a, b).ratio() computes it (Ratcliff/Obershelp
 * with the automatic junk heuristic for long texts), so that "almost the same message" means the same as before.
 */
export function similarity(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  const total = x.length + y.length;
  if (!total) return 1;
  const b2j = new Map<string, number[]>();
  y.forEach((ch, j) => {
    const list = b2j.get(ch);
    if (list) list.push(j);
    else b2j.set(ch, [j]);
  });
  if (y.length >= 200) {
    const limit = Math.floor(y.length / 100) + 1;
    for (const [ch, list] of [...b2j.entries()]) if (list.length > limit) b2j.delete(ch);
  }
  const longest = (alo: number, ahi: number, blo: number, bhi: number): [number, number, number] => {
    let besti = alo;
    let bestj = blo;
    let bestsize = 0;
    let j2len = new Map<number, number>();
    for (let i = alo; i < ahi; i++) {
      const next = new Map<number, number>();
      for (const j of b2j.get(x[i]) ?? []) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const k = (j2len.get(j - 1) ?? 0) + 1;
        next.set(j, k);
        if (k > bestsize) {
          besti = i - k + 1;
          bestj = j - k + 1;
          bestsize = k;
        }
      }
      j2len = next;
    }
    // popular elements are not indexed, but they still extend a match (as in difflib without a junk function)
    while (besti > alo && bestj > blo && x[besti - 1] === y[bestj - 1]) {
      besti--;
      bestj--;
      bestsize++;
    }
    while (besti + bestsize < ahi && bestj + bestsize < bhi && x[besti + bestsize] === y[bestj + bestsize]) bestsize++;
    return [besti, bestj, bestsize];
  };
  let matches = 0;
  const queue: [number, number, number, number][] = [[0, x.length, 0, y.length]];
  while (queue.length) {
    const [alo, ahi, blo, bhi] = queue.pop()!;
    const [i, j, k] = longest(alo, ahi, blo, bhi);
    if (k) {
      matches += k;
      if (alo < i && blo < j) queue.push([alo, i, blo, j]);
      if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
    }
  }
  return (2 * matches) / total;
}
