/**
 * Md3FormField —— 表单项分子：Label + 输入框 + 帮助/错误文案。
 *
 * 四态：normal / focused / error（error 非空时显示错误文案）/ disabled。
 */
import { AppTheme, Md3ColorScheme } from '../theme/AppTheme';
import { Md3Text, Md3TextScale, Md3TextTone } from '../atoms/Text';

@Component
export struct Md3FormField {
  @Prop label: string = '';
  @Prop value: string = '';
  @Prop placeholder: string = '';
  @Prop helper: string = '';
  @Prop error: string = '';
  @Prop isEnabled: boolean = true;

  onChange: (value: string) => void = () => {};

  @StorageProp('md3.revision') kitThemeRevision: number = 0;

  private colors(): Md3ColorScheme {
    return AppTheme.scheme(this.kitThemeRevision);
  }

  build() {
    Column({ space: AppTheme.spacing.xs }) {
      if (this.label !== '') {
        Md3Text({ content: this.label, textScale: Md3TextScale.LabelSmall, tone: Md3TextTone.OnSurfaceVariant })
      }
      TextInput({ text: this.value, placeholder: this.placeholder })
        .width('100%')
        .height(AppTheme.spacing.xxl + AppTheme.spacing.lg)
        .padding({ left: AppTheme.spacing.md, right: AppTheme.spacing.md })
        .fontSize(AppTheme.typography.bodyMedium.size)
        .fontColor(this.colors().onSurface)
        .placeholderColor(this.colors().onSurfaceVariant)
        .caretColor(this.colors().primary)
        .backgroundColor(this.colors().surfaceContainerHigh)
        .borderRadius(AppTheme.radius.md)
        .border(this.error !== ''
          ? { width: 1, color: this.colors().error }
          : { width: 0, color: this.colors().transparent })
        .enabled(this.isEnabled)
        .onChange((next: string) => {
          this.onChange(next);
        })
      if (this.error !== '') {
        Md3Text({ content: this.error, textScale: Md3TextScale.LabelSmall, tone: Md3TextTone.Error })
      } else if (this.helper !== '') {
        Md3Text({ content: this.helper, textScale: Md3TextScale.LabelSmall, tone: Md3TextTone.OnSurfaceVariant })
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }
}
