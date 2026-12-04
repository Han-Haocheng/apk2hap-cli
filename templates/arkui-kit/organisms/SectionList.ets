/**
 * Md3SectionList —— 分组列表有机体：分组标题 + ListItem + 分割线归属。
 *
 * 四态：normal / 有选中项 / 空分组 / disabled（沿用 ListItem 四态）。
 */
import { AppTheme, Md3ColorScheme } from '../theme/AppTheme';
import { Md3Text, Md3TextScale, Md3TextTone } from '../atoms/Text';
import { Md3ListItem } from '../molecules/ListItem';

export interface Md3Section {
  title: string;
  items: string[];
}

@Component
export struct Md3SectionList {
  @Prop sections: Md3Section[] = [];
  @Prop selected: string = '';

  onItemTap: (title: string, sectionTitle: string) => void = () => {};

  @StorageProp('md3.revision') kitThemeRevision: number = 0;

  private colors(): Md3ColorScheme {
    return AppTheme.scheme(this.kitThemeRevision);
  }

  build() {
    Column({ space: AppTheme.spacing.lg }) {
      ForEach(this.sections, (section: Md3Section) => {
        Column({ space: AppTheme.spacing.xs }) {
          Md3Text({ content: section.title, textScale: Md3TextScale.LabelSmall, tone: Md3TextTone.OnSurfaceVariant })
          Column() {
            ForEach(section.items, (item: string, index: number) => {
              Md3ListItem({
                title: item,
                showDivider: index < section.items.length - 1,
                selected: this.selected === item,
                onItemTap: () => {
                  this.onItemTap(item, section.title);
                }
              })
            }, (item: string) => section.title + '/' + item)
          }
          .width('100%')
          .backgroundColor(this.colors().surfaceContainer)
          .borderRadius(AppTheme.radius.lg)
          .clip(true)
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
      }, (section: Md3Section) => section.title)
    }
    .width('100%')
  }
}
