/**
 * Md3Dialog —— 对话框有机体：遮罩 + 面板 + 标题/正文 + 动作区。
 *
 * 四态：hidden / visible / confirm / cancel（按钮各自回调）。
 */
import { AppTheme, Md3ColorScheme } from '../theme/AppTheme';
import { Md3Button, Md3ButtonVariant } from '../atoms/Button';
import { Md3Text, Md3TextScale, Md3TextTone } from '../atoms/Text';

@Component
export struct Md3Dialog {
  @Prop visible: boolean = false;
  @Prop title: string = '';
  @Prop message: string = '';
  @Prop confirmLabel: string = '确定';
  @Prop cancelLabel: string = '取消';

  onConfirm: () => void = () => {};
  onCancel: () => void = () => {};

  @StorageProp('md3.revision') kitThemeRevision: number = 0;

  private colors(): Md3ColorScheme {
    return AppTheme.scheme(this.kitThemeRevision);
  }

  build() {
    if (this.visible) {
      Stack({ alignContent: Alignment.Center }) {
        Column()
          .width('100%')
          .height('100%')
          .backgroundColor(this.colors().scrim)
          .opacity(0.4)
        Column({ space: AppTheme.spacing.md }) {
          Md3Text({ content: this.title, textScale: Md3TextScale.TitleLarge, tone: Md3TextTone.OnSurface })
          if (this.message !== '') {
            Md3Text({ content: this.message, textScale: Md3TextScale.BodyMedium, tone: Md3TextTone.OnSurfaceVariant })
          }
          Row({ space: AppTheme.spacing.sm }) {
            Md3Button({
              label: this.cancelLabel,
              variant: Md3ButtonVariant.Text,
              onTap: () => {
                this.onCancel();
              }
            })
            Md3Button({
              label: this.confirmLabel,
              variant: Md3ButtonVariant.Filled,
              onTap: () => {
                this.onConfirm();
              }
            })
          }
          .width('100%')
          .justifyContent(FlexAlign.End)
        }
        .width('86%')
        .padding(AppTheme.spacing.lg)
        .backgroundColor(this.colors().surfaceContainerHigh)
        .borderRadius(AppTheme.radius.xl)
        .alignItems(HorizontalAlign.Start)
      }
      .width('100%')
      .height('100%')
    }
  }
}
