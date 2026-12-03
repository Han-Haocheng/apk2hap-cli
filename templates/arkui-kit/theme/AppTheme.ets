/**
 * AppTheme —— MD3 主题入口（tokens/md3.tokens.json 的 ArkTS 只读映射）。
 *
 * 约定：
 *   - 颜色/圆角/间距/字号/阴影/动效全部来自 token，组件里不许再写字面量；
 *   - 对外只暴露只读访问：AppTheme.color.primary / AppTheme.radius.lg / AppTheme.typography.titleMedium …
 *   - 切主题只改一处：AppTheme.setMode(Md3ThemeMode.Dark)。切换会 bump 'md3.revision'，
 *     组件用 @StorageProp('md3.revision') 订阅后自动重建并重取颜色。
 *   - tokens 改动后本文件的常量要同步（1:1 对应，README 的 token 表是校验口径）。
 */
export enum Md3ThemeMode {
  Light = 0,
  Dark = 1,
  System = 2
}

export interface Md3ColorScheme {
  primary: string;
  onPrimary: string;
  primaryContainer: string;
  onPrimaryContainer: string;
  secondary: string;
  onSecondary: string;
  secondaryContainer: string;
  onSecondaryContainer: string;
  tertiary: string;
  onTertiary: string;
  tertiaryContainer: string;
  onTertiaryContainer: string;
  surface: string;
  onSurface: string;
  surfaceVariant: string;
  onSurfaceVariant: string;
  surfaceContainer: string;
  outline: string;
  outlineVariant: string;
  error: string;
  onError: string;
  errorContainer: string;
  onErrorContainer: string;
  scrim: string;
  transparent: string;
}

export interface Md3Radius {
  none: number;
  xs: number;
  sm: number;
  md: number;
  lg: number;
  xl: number;
  full: number;
}

export interface Md3Spacing {
  xs: number;
  sm: number;
  md: number;
  lg: number;
  xl: number;
  xxl: number;
}

export interface Md3TypeScale {
  size: number;
  lineHeight: number;
  weight: number;
}

export interface Md3Typography {
  labelSmall: Md3TypeScale;
  bodyMedium: Md3TypeScale;
  titleMedium: Md3TypeScale;
  titleLarge: Md3TypeScale;
  headlineSmall: Md3TypeScale;
}

export interface Md3Shadow {
  radius: number;
  offsetY: number;
  color: string;
}

export interface Md3Elevation {
  level1: Md3Shadow;
  level2: Md3Shadow;
  level3: Md3Shadow;
}

export interface Md3Curves {
  standard: Curve;
  decelerate: Curve;
  accelerate: Curve;
}

export interface Md3Motion {
  instant: number;
  short: number;
  medium: number;
  curves: Md3Curves;
}

/** 'md3.revision'：主题版本号。setMode / setSystemDark / setReduceMotion 都会 +1。 */
const KEY_REVISION: string = 'md3.revision';
/** 'md3.themeMode'：AppStorage 里存 Md3ThemeMode 的数值。 */
const KEY_MODE: string = 'md3.themeMode';
/** 'md3.systemDark'：宿主把系统深色开关写进来（System 模式下用它）。 */
const KEY_SYSTEM_DARK: string = 'md3.systemDark';
/** 'md3.reduceMotion'：宿主把「减少动效」写进来，动效时长降级为 0。 */
const KEY_REDUCE_MOTION: string = 'md3.reduceMotion';

const LIGHT: Md3ColorScheme = {
  primary: '#6750A4', onPrimary: '#FFFFFF',
  primaryContainer: '#EADDFF', onPrimaryContainer: '#21005D',
  secondary: '#625B71', onSecondary: '#FFFFFF',
  secondaryContainer: '#E8DEF8', onSecondaryContainer: '#1D192B',
  tertiary: '#7D5260', onTertiary: '#FFFFFF',
  tertiaryContainer: '#FFD8E4', onTertiaryContainer: '#31111D',
  surface: '#FFFBFE', onSurface: '#1C1B1F',
  surfaceVariant: '#E7E0EC', onSurfaceVariant: '#49454F',
  surfaceContainer: '#F3EDF7',
  outline: '#79747E', outlineVariant: '#CAC4D0',
  error: '#B3261E', onError: '#FFFFFF',
  errorContainer: '#F9DEDC', onErrorContainer: '#410E0B',
  scrim: '#000000', transparent: '#00000000'
};

const DARK: Md3ColorScheme = {
  primary: '#D0BCFF', onPrimary: '#381E72',
  primaryContainer: '#4F378B', onPrimaryContainer: '#EADDFF',
  secondary: '#CCC2DC', onSecondary: '#332D41',
  secondaryContainer: '#4A4458', onSecondaryContainer: '#E8DEF8',
  tertiary: '#EFB8C8', onTertiary: '#492532',
  tertiaryContainer: '#633B48', onTertiaryContainer: '#FFD8E4',
  surface: '#1C1B1F', onSurface: '#E6E1E5',
  surfaceVariant: '#49454F', onSurfaceVariant: '#CAC4D0',
  surfaceContainer: '#211F26',
  outline: '#938F99', outlineVariant: '#49454F',
  error: '#F2B8B5', onError: '#601410',
  errorContainer: '#8C1D18', onErrorContainer: '#F9DEDC',
  scrim: '#000000', transparent: '#00000000'
};

const RADIUS: Md3Radius = { none: 0, xs: 4, sm: 8, md: 12, lg: 16, xl: 28, full: 9999 };
const SPACING: Md3Spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 };
const TYPOGRAPHY: Md3Typography = {
  labelSmall: { size: 11, lineHeight: 16, weight: 500 },
  bodyMedium: { size: 14, lineHeight: 20, weight: 400 },
  titleMedium: { size: 16, lineHeight: 24, weight: 500 },
  titleLarge: { size: 22, lineHeight: 28, weight: 400 },
  headlineSmall: { size: 24, lineHeight: 32, weight: 400 }
};
const ELEVATION: Md3Elevation = {
  level1: { radius: 3, offsetY: 1, color: '#1F000000' },
  level2: { radius: 6, offsetY: 2, color: '#24000000' },
  level3: { radius: 12, offsetY: 4, color: '#33000000' }
};
const MOTION: Md3Motion = {
  instant: 120,
  short: 180,
  medium: 240,
  curves: { standard: Curve.EaseInOut, decelerate: Curve.EaseOut, accelerate: Curve.EaseIn }
};

/**
 * 主题只读入口。所有 getter 都是纯读数，不做副作用；写状态只走 setMode / setSystemDark / setReduceMotion。
 * 组件里统一这样接：
 *   @StorageProp('md3.revision') kitThemeRevision: number = 0;
 *   ... AppTheme.color.primary ... AppTheme.radius.lg ...
 */
export class AppTheme {
  /** 组件订阅用的版本号 key（@StorageProp 只接受字符串字面量，这里给文档与宿主用）。 */
  static readonly revisionKey: string = KEY_REVISION;
  static readonly modeKey: string = KEY_MODE;
  static readonly systemDarkKey: string = KEY_SYSTEM_DARK;
  static readonly reduceMotionKey: string = KEY_REDUCE_MOTION;

  /** 唯一主题切换点：Light / Dark / System。 */
  static setMode(mode: Md3ThemeMode): void {
    AppStorage.setOrCreate<number>(KEY_MODE, mode);
    AppTheme.bump();
  }

  static get mode(): Md3ThemeMode {
    const raw = AppStorage.get<number>(KEY_MODE);
    if (raw === undefined) {
      return Md3ThemeMode.System;
    }
    return raw === Md3ThemeMode.Dark ? Md3ThemeMode.Dark
      : raw === Md3ThemeMode.Light ? Md3ThemeMode.Light : Md3ThemeMode.System;
  }

  /** 宿主在系统深浅色变化时调用（API 12 用 resourceManager.getConfigurationSync().colorMode 判断后传入）。 */
  static setSystemDark(dark: boolean): void {
    AppStorage.setOrCreate<boolean>(KEY_SYSTEM_DARK, dark);
    AppTheme.bump();
  }

  /** 「减少动效」开关：宿主可接系统无障碍设置；拿不到时保持 false（动效照常）。 */
  static setReduceMotion(reduce: boolean): void {
    AppStorage.setOrCreate<boolean>(KEY_REDUCE_MOTION, reduce);
    AppTheme.bump();
  }

  static get reduceMotion(): boolean {
    return AppStorage.get<boolean>(KEY_REDUCE_MOTION) ?? false;
  }

  static get isDark(): boolean {
    const mode = AppTheme.mode;
    if (mode === Md3ThemeMode.Dark) {
      return true;
    }
    if (mode === Md3ThemeMode.Light) {
      return false;
    }
    return AppStorage.get<boolean>(KEY_SYSTEM_DARK) ?? false;
  }

  static get color(): Md3ColorScheme {
    return AppTheme.isDark ? DARK : LIGHT;
  }

  static get radius(): Md3Radius {
    return RADIUS;
  }

  static get spacing(): Md3Spacing {
    return SPACING;
  }

  static get typography(): Md3Typography {
    return TYPOGRAPHY;
  }

  static get elevation(): Md3Elevation {
    return ELEVATION;
  }

  static get motion(): Md3Motion {
    return MOTION;
  }

  /** 动效时长：reduceMotion 时一律 0ms（组件仍走同一条代码路径，只是不播动画）。 */
  static motionDuration(base: number): number {
    return AppTheme.reduceMotion ? 0 : base;
  }

  private static bump(): void {
    const current = AppStorage.get<number>(KEY_REVISION) ?? 0;
    AppStorage.setOrCreate<number>(KEY_REVISION, current + 1);
  }
}
