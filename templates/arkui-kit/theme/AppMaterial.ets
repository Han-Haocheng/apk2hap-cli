/**
 * AppMaterial —— HarmonyOS 7（API 26，Stage 模型）系统材质与光感封装。
 *
 * 三行对外 API：
 *   AppMaterial.supported(): boolean                      // 设备是否支持沉浸材质（false 时挂材质无效果）
 *   AppMaterial.level(): uiMaterial.MaterialLevel         // EXQUISITE(0) / GENTLE(1) / SMOOTH(2)
 *   AppMaterial.resolve(role, interactive): Material | undefined  // 不支持返回 undefined；None 返回 Material.empty
 *
 * 组件用法（不要直接在 build 里 new）：
 *   .systemMaterial(AppMaterial.resolve(this.material, true))
 *
 * 降级：resolve 返回 undefined 时组件必须回到 token 外观（背景/描边/阴影），见各组件 materialOn()。
 */
import { uiMaterial } from '@kit.ArkUI';
import { AppTheme } from './AppTheme';

/** 材质角色：与 tokens/md3.tokens.json 的 material.roles 一一对应。 */
export enum MaterialRole {
  /** 组件级关闭材质（uiMaterial.Material.empty）。 */
  None = 0,
  UltraThin = 1,
  Thin = 2,
  Regular = 3,
  Thick = 4,
  UltraThick = 5
}

export class AppMaterial {
  /** resolve 缓存：key = role + 是否 interactive；避免在 build() 里反复 new。 */
  private static materialCache: Map<string, uiMaterial.Material> = new Map<string, uiMaterial.Material>();
  private static supportedCache: boolean | undefined = undefined;
  private static levelCache: uiMaterial.MaterialLevel | undefined = undefined;

  /** 设备是否支持沉浸材质；结果缓存（系统能力在进程内不变）。 */
  static supported(): boolean {
    const cached = AppMaterial.supportedCache;
    if (cached !== undefined) {
      return cached;
    }
    const probed = uiMaterial.isImmersiveMaterialSupported();
    AppMaterial.supportedCache = probed;
    return probed;
  }

  /** 设备算力档位；供 demo/调试显示，UI 可据此隐藏高算力效果。 */
  static level(): uiMaterial.MaterialLevel {
    const cached = AppMaterial.levelCache;
    if (cached !== undefined) {
      return cached;
    }
    const probed = uiMaterial.getGlobalMaterialLevel();
    AppMaterial.levelCache = probed;
    return probed;
  }

  /** 角色 → ImmersiveStyle；None 无样式。 */
  static styleOf(role: MaterialRole): uiMaterial.ImmersiveStyle | undefined {
    if (role === MaterialRole.UltraThin) {
      return uiMaterial.ImmersiveStyle.ULTRA_THIN;
    }
    if (role === MaterialRole.Thin) {
      return uiMaterial.ImmersiveStyle.THIN;
    }
    if (role === MaterialRole.Regular) {
      return uiMaterial.ImmersiveStyle.REGULAR;
    }
    if (role === MaterialRole.Thick) {
      return uiMaterial.ImmersiveStyle.THICK;
    }
    if (role === MaterialRole.UltraThick) {
      return uiMaterial.ImmersiveStyle.ULTRA_THICK;
    }
    return undefined;
  }

  /**
   * 解析材质实例：
   *   - None → uiMaterial.Material.empty（组件级关闭）
   *   - 设备不支持 → undefined（调用方回落 token 外观）
   *   - 其余 → 缓存命中或新建 ImmersiveMaterial
   */
  static resolve(role: MaterialRole, interactive: boolean): uiMaterial.Material | undefined {
    if (role === MaterialRole.None) {
      return uiMaterial.Material.empty;
    }
    if (!AppMaterial.supported()) {
      return undefined;
    }
    const key = String(role) + (interactive ? ':i' : ':s');
    const hit = AppMaterial.materialCache.get(key);
    if (hit !== undefined) {
      return hit;
    }
    const style = AppMaterial.styleOf(role);
    if (style === undefined) {
      return undefined;
    }
    const options: uiMaterial.ImmersiveOptions = {
      style: style,
      interactive: interactive,
      applyShadow: AppTheme.material.applyShadow,
      // 只对 $r('sys.color.*') 生效；我们的 token 是字面色，恒关，避免误导。
      colorInvert: false,
      lightEffect: interactive ? { color: AppTheme.material.lightEffectColor } : null
    };
    const made = new uiMaterial.ImmersiveMaterial(options);
    AppMaterial.materialCache.set(key, made);
    return made;
  }

  /** 主题/配置变化后如需要重建材质（本批未用，留给宿主）。 */
  static invalidate(): void {
    AppMaterial.materialCache.clear();
    AppMaterial.supportedCache = undefined;
    AppMaterial.levelCache = undefined;
  }
}
