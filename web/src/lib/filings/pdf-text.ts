/**
 * Text of each PDF page as lines, so a figure can be cited by page and verbatim line.
 * Text items are grouped into lines by their baseline and ordered left to right; slide decks
 * and tables come out as one line per visual row.
 */
type TextItem = { str: string; transform: number[]; width: number; hasEOL?: boolean };

export function itemsToLines(items: TextItem[]): string[] {
  const rows: { y: number; parts: { x: number; end: number; s: string }[] }[] = [];
  for (const item of items) {
    if (!item.str || !item.str.trim()) continue;
    const x = item.transform[4], y = item.transform[5];
    const size = Math.abs(item.transform[3]) || 10;
    let row = rows.find(r => Math.abs(r.y - y) <= size * 0.4);
    if (!row) rows.push(row = { y, parts: [] });
    row.parts.push({ x, end: x + item.width, s: item.str });
  }
  rows.sort((a, b) => b.y - a.y);
  return rows.map(row => {
    row.parts.sort((a, b) => a.x - b.x);
    let line = "", lastEnd = -Infinity;
    for (const p of row.parts) {
      line += (line && p.x - lastEnd > 1 && !line.endsWith(" ") && !p.s.startsWith(" ") ? " " : "") + p.s;
      lastEnd = p.end;
    }
    return line.replace(/\s+/g, " ").trim();
  }).filter(Boolean);
}

export async function pdfPages(bytes: Uint8Array): Promise<string[]> {
  const { getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const pages: string[] = [];
  try {
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      pages.push(itemsToLines(content.items as TextItem[]).join("\n"));
      page.cleanup();
    }
  } finally {
    await pdf.cleanup?.();
  }
  return pages;
}
