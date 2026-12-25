/** How messages name an item: its design number, or its description when it has none. */
export function itemLabel(item: { designNo: string | null; description: string }): string {
  return item.designNo || item.description;
}
