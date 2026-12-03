/**
 * Md3BottomSheet —— 底部弹层有机体：遮罩 + 拖拽把手 + 面板 + 材质。
 *
 * 四态：hidden / visible / dragging（把手示意）/ disabled（不响应，由调用方不渲染）。
 */
import { AppTheme, Md3ColorScheme } from '../theme/AppTheme';
import { AppMaterial, MaterialRole } from '../theme/AppMaterial';
import { Md3Text, Md3TextScale, Md3TextTone } from '../atoms/Text';

@Component
export struct Md3BottomSheet {
  @Prop visible: boolean = false;
  @Prop title: string = '';
  onClose: () => void = () => {};
  @BuilderParam content: () => void = this.emptyContent;

  @StorageProp('md3.revision') kitThemeRevision: number = 0;

  @Builder
  emptyContent() {
  }

  private colors(): Md3ColorScheme {
    return AppTheme.scheme(this.kitThemeRevision);
  }

  build() {
    if (this.visible) {
      Stack({ alignContent: Alignment.Bottom }) {
        Column()
          .width('100%')
          .height('100%')
          .backgroundColor(this.colors().scrim)
          .opacity(0.32)
          .onClick(() => {
            this.onClose();
          })
        Column({ space: AppTheme.spacing.md }) {
          Row()
            .width(AppTheme.spacing.xxl)
            .height(AppTheme.spacing.xs)
            .borderRadius(AppTheme.radius.full)
            .backgroundColor(this.colors().outlineVariant)
          Md3Text({ content: this.title, textScale: Md3TextScale.TitleMedium, tone: Md3TextTone.OnSurface })
          this.content()
        }
        .width('100%')
        .padding({
          left: AppTheme.spacing.lg,
          right: AppTheme.spacing.lg,
          top: AppTheme.spacing.md,
          bottom: AppTheme.spacing.xxl
        })
        .backgroundColor(this.colors().surfaceContainerHigh)
        .borderRadius({ topLeft: AppTheme.radius.xl, topRight: AppTheme.radius.xl })
        .systemMaterial(AppMaterial.resolve(MaterialRole.Thick, false))
      }
      .width('100%')
      .height('100%')
    }
  }
}
