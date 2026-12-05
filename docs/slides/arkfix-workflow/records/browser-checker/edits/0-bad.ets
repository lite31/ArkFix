@Entry
@Component
struct Index {
  @State message: string = 42;
  @State extra: any = {};

  build() {
    Column() {
      Text(this.message)
        .fontSize(50)
        .fontWieght(FontWeight.Bold)
    }
  }
}
