// Cancelling a bill undoes exactly what that bill did to stock: its own stock_movements rows.
// A bill saved while "Track stock" was OFF has none, so nothing changes.

export type Moved = { itemId: string; qtyChange: number }; // + came in, - went out
export type Shortfall = { itemId: string; wanted: number; taken: number; short: number };

/**
 * The opposite of each movement. Stock never goes below 0: when there is less left than the bill
 * brought in, only what is left is taken, and the rest is reported as a shortfall.
 */
export function undoMovements(
  moved: Moved[],
  stock: Map<string, number>,
): { changes: Moved[]; shortfalls: Shortfall[] } {
  const left = new Map(stock);
  const short = new Map<string, Shortfall>();
  const changes: Moved[] = [];
  for (const m of moved) {
    const have = left.get(m.itemId);
    if (have === undefined) throw new Error(`undoMovements: item ${m.itemId} not loaded.`);
    const wanted = -m.qtyChange;
    const change = Math.max(wanted, -have);
    left.set(m.itemId, have + change);
    if (change !== 0) changes.push({ itemId: m.itemId, qtyChange: change });
    const s = short.get(m.itemId) ?? { itemId: m.itemId, wanted: 0, taken: 0, short: 0 };
    if (wanted < 0) {
      s.wanted += -wanted;
      s.taken += -change;
      s.short = s.wanted - s.taken;
      short.set(m.itemId, s);
    }
  }
  return { changes, shortfalls: [...short.values()].filter((s) => s.short > 0) };
}
