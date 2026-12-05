import { Item, label } from '../model/Item';

@Entry
@Component
struct Index {
  @State items: Item[] = [
    { title: 'Apples', count: 3 },
    { title: 'Pears', count: '5' },
  ];

  build() {
    Column() {
      ForEach(this.items, (item: Item) => {
        Text(label(item))
          .fontSize(24)
          .maxLines(1)
          .textOverflow(TextOverflow.Ellipsis)
      }, (item: Item) => item.title)
    }
    .width('100%')
  }
}
