/**
 * Md3CardHeader —— 卡片头分子：标题（+ 副标题）+ Badge + 可选尾部动作。
 *
 * 四态：normal / withBadge / withAction / disabled（动作禁用）。
 */
import { AppTheme, Md3ColorScheme } from '../theme/AppTheme';
import { Md3Badge } from '../atoms/Badge';
import { Md3Button, Md3ButtonVariant } from '../atoms/Button';
import { Md3Text, Md3TextScale, Md3TextTone } from '../atoms/Text';

@Component
export struct Md3CardHeader {
  @Prop title: string = '';
  @Prop subtitle: string = '';
  @Prop badgeCount: number = 0;
  @Prop actionLabel: string = '';
  @Prop isEnabled: boolean = true;

  onAction: () => void = () => {};

  @StorageProp('md3.revision') kitThemeRevision: number = 0;

  private colors(): Md3ColorScheme {
    return AppTheme.scheme(this.kitThemeRevision);
  }

  build() {
    Row({ space: AppTheme.spacing.sm }) {
      Column({ space: AppTheme.spacing.xs }) {
        Md3Text({ content: this.title, textScale: Md3TextScale.TitleMedium, tone: Md3TextTone.OnSurface })
        if (this.subtitle !== '') {
          Md3Text({ content: this.subtitle, textScale: Md3TextScale.LabelSmall, tone: Md3TextTone.OnSurfaceVariant })
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
      if (this.badgeCount > 0) {
        Md3Badge({ count: this.badgeCount })
      }
      if (this.actionLabel !== '') {
        Md3Button({
          label: this.actionLabel,
          variant: Md3ButtonVariant.Text,
          isEnabled: this.isEnabled,
          onTap: () => {
            this.onAction();
          }
        })
      }
    }
    .width('100%')
    .padding({ left: AppTheme.spacing.lg, right: AppTheme.spacing.lg })
  }
}
