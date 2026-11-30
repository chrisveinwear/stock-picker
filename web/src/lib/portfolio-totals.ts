export type Position = { units: number; unitCost: number | null; price: number | null };

// Market value can be shown without cost. P&L requires both on the same position.
export function positionTotals(positions: Position[]) {
  let value = 0, fullCost = 0, cost = 0, comparableValue = 0, priced = 0;
  for (const { units, unitCost, price } of positions) {
    if (unitCost != null && unitCost > 0) fullCost += units * unitCost;
    if (price == null || !(price > 0)) continue;
    value += units * price;
    priced++;
    if (unitCost == null || !(unitCost > 0)) continue;
    comparableValue += units * price;
    cost += units * unitCost;
  }
  const pnl = comparableValue - cost;
  return { value, fullCost, cost, pnl, pnlPct: cost > 0 ? pnl / cost * 100 : null, priced, count: positions.length };
}
