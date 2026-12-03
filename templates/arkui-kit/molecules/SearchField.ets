/**
 * Md3SearchField —— 搜索分子：Icon + TextInput + 清除按钮。
 *
 * 四态：normal / focused（TextInput 原生光标）/ filled（有值显示清除）/ disabled。
 */
import { AppTheme, Md3ColorScheme } from '../theme/AppTheme';
import { Md3Icon } from '../atoms/Icon';
import { Md3TextTone } from '../atoms/Text';

@Component
export struct Md3SearchField {
  @Prop placeholder: string = '搜索';
  @Prop value: string = '';
  @Prop isEnabled: boolean = true;

  onChange: (value: string) => void = () => {};
  onSubmit: () => void = () => {};
  onClear: () => void = () => {};

  @StorageProp('md3.revision') kitThemeRevision: number = 0;

  private colors(): Md3ColorScheme {
    return AppTheme.scheme(this.kitThemeRevision);
  }

  build() {
    Row({ space: AppTheme.spacing.sm }) {
      Md3Icon({ glyph: '⌕', iconSize: AppTheme.spacing.lg, tone: Md3TextTone.OnSurfaceVariant })
      TextInput({ text: this.value, placeholder: this.placeholder })
        .layoutWeight(1)
        .height(AppTheme.spacing.xxl)
        .fontSize(AppTheme.typography.bodyMedium.size)
        .fontColor(this.colors().onSurface)
        .placeholderColor(this.colors().onSurfaceVariant)
        .caretColor(this.colors().primary)
        .backgroundColor(this.colors().transparent)
        .enabled(this.isEnabled)
        .onChange((next: string) => {
          this.onChange(next);
        })
        .onSubmit(() => {
          this.onSubmit();
        })
      if (this.value !== '') {
        Row() {
          Md3Icon({ glyph: '✕', iconSize: AppTheme.spacing.md, tone: Md3TextTone.OnSurfaceVariant })
        }
        .onClick(() => {
          this.onClear();
        })
      }
    }
    .width('100%')
    .height(AppTheme.spacing.xxl + AppTheme.spacing.lg)
    .padding({ left: AppTheme.spacing.lg, right: AppTheme.spacing.lg })
    .backgroundColor(this.colors().surfaceContainerHigh)
    .borderRadius(AppTheme.radius.full)
    .opacity(this.isEnabled ? 1 : 0.6)
  }
}
