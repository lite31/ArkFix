export interface Item {
  title: string;
  count: number;
}

export function label(item: Item): string {
  return `${item.title}: ${item.cout}`;
}
