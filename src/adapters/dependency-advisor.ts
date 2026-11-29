#!/usr/bin/env node
/**
 * dependency-advisor —— Android 依赖/API 替换 advisor（离线、确定性、零依赖）。
 *
 * 输入：Gradle 脚本（build.gradle / build.gradle.kts / gradle/libs.versions.toml）与源码 imports。
 * 输出：dependency-worklist.json + dependency-worklist.md —— 按依赖分组，status = auto | partial | manual | none：
 *   auto    可机械替换（删依赖/换声明即可，无业务改写）
 *   partial 部分可替换（系统 API/adapter 覆盖一部分，剩余人工）
 *   manual  需手写（自研/适配层，无现成包）
 *   none    OHPM/ArkTS 无等价（不假装可转）
 * 每项附：Harmony 候选（OHPM/ArkTS/系统 API/自研）、使用面（文件/import/使用行）、证据来源、
 * 许可证与风险。映射只来自内置离线表 + rules/android-equivalence.json，**不联网、不编造**。
 *
 * 用法：
 *   apk2hap dependency-advisor --root <android 工程> [--out <dir>] [--json] [--md] [--help]
 *
 * 退出码：0 = 成功；1 = 扫描/写入失败；2 = 用法错误。
 * 确定性：依赖/证据/文件列表全部排序；无时间戳/随机数；源码只读不修改。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { codeRoot } from '../repo-root.ts';

const SCHEMA_VERSION = 1;
const TOOL = 'dependency-advisor';
const DEFAULT_OUT = join('out', 'dependency-advisor');
const MAX_EVIDENCE_REFS = 5;

type Status = 'auto' | 'partial' | 'manual' | 'none';
type LicenseRisk = 'low' | 'medium' | 'high' | 'unknown';

interface OhpmInfo {
  version: string | null;
  publishedAt: string | null;
  license: string | null;
}

interface Candidate {
  name: string;
  kind: 'ohpm' | 'arkts' | 'system' | 'self-built' | 'none' | 'ohpm-cpf';
  note: string;
  /** ohpm-cpf：来自 CPF 表（rules/cpf-libraries.json）的登记项；其它 kind 不带这些字段 */
  pkg?: string;
  repoUrl?: string;
  ohpm?: OhpmInfo | null;
  reason?: string;
}

interface CatalogEntry {
  id: string;
  groupPrefix?: string;
  aliases?: string[];
  imports: string[];
  status: Status;
  candidates: Candidate[];
  evidence: string[];
  equivalenceKeywords?: string[];
  license: { name: string; risk: LicenseRisk };
  risk: string;
  /** manual：给 agent 的最小待办（确定性文本，不调 AI） */
  manualAction?: string[];
  /** manual：无法转（需先做产品/技术决策），与 agentAction 分开 */
  blocked?: boolean;
  blockedReason?: string;
}

const STATUS_ORDER: Status[] = ['auto', 'partial', 'manual', 'none'];
const STATUS_LABEL: Record<Status, string> = {
  auto: '可机械替换',
  partial: '部分可机械替换',
  manual: '需手写',
  none: '无等价',
};

/** 内置离线映射：只放“有依据”的候选；OHPM 没有等价包的写明 none。 */
const CATALOG: CatalogEntry[] = [
  {
    id: 'androidx.room',
    groupPrefix: 'androidx.room',
    aliases: ['androidx.room:room-runtime', 'androidx.room:room-ktx', 'androidx.room:room-compiler'],
    imports: ['androidx.room'],
    status: 'none',
    candidates: [
      { name: '@ohos.data.relationalStore', kind: 'system', note: 'RdbStore / executeSql / querySql 可承接 SQL 访问' },
      { name: '自研 DAO/实体映射层', kind: 'self-built', note: 'Room 注解、KSP 生成代码、Migration 需手写' },
    ],
    evidence: ['无同名 OHPM 移植版（只按同名/连字符前缀保守匹配）；OHPM 侧仅系统 relationalStore 可承接', 'rules/android-equivalence.json 有 RoomDatabase→relationalStore 的 API 级映射'],
    equivalenceKeywords: ['RoomDatabase', '@Entity 字段'],
    license: { name: 'Apache-2.0', risk: 'low' },
    risk: '需重写 DAO/DDL/事务；KSP 生成代码不可直接迁移',
  },
  {
    id: 'com.google.code.gson',
    groupPrefix: 'com.google.code.gson',
    aliases: ['com.google.code.gson:gson'],
    imports: ['com.google.gson'],
    status: 'none',
    candidates: [
      { name: '@ohos.util.json', kind: 'system', note: 'JSON.parse/stringify 可替代大部分 DTO 序列化' },
      { name: '自研序列化适配层', kind: 'self-built', note: 'TypeAdapter/泛型/多态需手写' },
    ],
    evidence: ['无同名 OHPM 移植版（只按同名/连字符前缀保守匹配）'],
    license: { name: 'Apache-2.0', risk: 'low' },
    risk: '反射式 TypeAdapter/字段命名策略需手工映射',
  },
  {
    id: 'com.squareup.okhttp3',
    groupPrefix: 'com.squareup.okhttp3',
    aliases: ['com.squareup.okhttp3:okhttp', 'com.squareup.okhttp3:logging-interceptor'],
    imports: ['okhttp3'],
    status: 'none',
    candidates: [
      { name: '@ohos.net.http', kind: 'system', note: 'HTTP 请求/响应可覆盖基础调用' },
      { name: '@ohos.remoteCommunicationKit（rcp）', kind: 'system', note: '新版网络栈，按 SDK 可用性选择' },
      { name: '自研拦截器/连接池适配', kind: 'self-built', note: 'Interceptor/CookieJar/缓存策略需手写' },
    ],
    evidence: ['@ohos/httpclient 是 OkHttp 的 OpenHarmony 移植版（自述以 OKHTTP 为基础）：有移植版但非 drop-in，拦截器/连接池需按 ArkTS 重写'],
    license: { name: 'Apache-2.0', risk: 'low' },
    risk: '拦截器链、连接池、证书校验语义需重新实现或降级',
  },
  {
    id: 'androidx.compose',
    groupPrefix: 'androidx.compose',
    imports: ['androidx.compose'],
    status: 'none',
    candidates: [
      { name: 'ArkUI 声明式 UI', kind: 'arkts', note: '布局/状态/动画按 ArkUI 重写，不能包级替换' },
      { name: '自研组件库', kind: 'self-built', note: '复用设计系统时按项目沉淀' },
    ],
    evidence: ['OHPM 无 Compose 等价包', 'UI 语义重写不在机械替换范围'],
    license: { name: 'Apache-2.0', risk: 'low' },
    risk: 'UI 结构、测量/重组语义不同；必须人工重写并走 UI 门禁',
  },
  {
    id: 'com.google.android.material',
    groupPrefix: 'com.google.android.material',
    imports: ['com.google.android.material'],
    status: 'none',
    candidates: [{ name: 'ArkUI 组件 + 主题', kind: 'arkts', note: 'Material 组件语义按 ArkUI 重写' }],
    evidence: ['OHPM 无 Material Components 等价包'],
    license: { name: 'Apache-2.0', risk: 'low' },
    risk: '组件/主题/动效需重写',
  },
  {
    id: 'androidx.appcompat',
    groupPrefix: 'androidx.appcompat',
    imports: ['androidx.appcompat'],
    status: 'none',
    candidates: [{ name: 'UIAbility + ArkUI', kind: 'arkts', note: 'AppCompatActivity 生命周期改 UIAbility' }],
    evidence: ['OHPM 无 AppCompat 等价包'],
    license: { name: 'Apache-2.0', risk: 'low' },
    risk: 'Activity/Fragment 生命周期与返回栈需重写',
  },
  {
    id: 'androidx.activity',
    groupPrefix: 'androidx.activity',
    imports: ['androidx.activity'],
    status: 'none',
    candidates: [{ name: 'UIAbility', kind: 'arkts', note: 'Activity Result/ViewModel 改 Ability 生命周期与状态管理' }],
    evidence: ['OHPM 无 Activity 等价包'],
    license: { name: 'Apache-2.0', risk: 'low' },
    risk: '结果回调/生命周期需重写',
  },
  {
    id: 'androidx.fragment',
    groupPrefix: 'androidx.fragment',
    imports: ['androidx.fragment'],
    status: 'none',
    candidates: [{ name: 'ArkUI 页面/组件', kind: 'arkts', note: 'Fragment 拆分改页面/自定义组件' }],
    evidence: ['OHPM 无 Fragment 等价包'],
    license: { name: 'Apache-2.0', risk: 'low' },
    risk: 'Fragment 生命周期/事务需重写',
  },
  {
    id: 'androidx.recyclerview',
    groupPrefix: 'androidx.recyclerview',
    imports: ['androidx.recyclerview'],
    status: 'none',
    candidates: [{ name: 'List + LazyForEach', kind: 'arkts', note: 'IDataSource/复用语义按 ArkUI 重写' }],
    evidence: ['OHPM 无 RecyclerView 等价包'],
    license: { name: 'Apache-2.0', risk: 'low' },
    risk: 'Adapter/ViewHolder/复用需重写',
  },
  {
    id: 'androidx.constraintlayout',
    groupPrefix: 'androidx.constraintlayout',
    imports: ['androidx.constraintlayout'],
    status: 'none',
    candidates: [{ name: 'ArkUI 布局（Relative/Stack/Grid）', kind: 'arkts', note: '约束布局按 ArkUI 布局重写' }],
    evidence: ['OHPM 无 ConstraintLayout 等价包'],
    license: { name: 'Apache-2.0', risk: 'low' },
    risk: '约束/比例/链式布局需重写',
  },
  {
    id: 'androidx.swiperefreshlayout',
    groupPrefix: 'androidx.swiperefreshlayout',
    imports: ['androidx.swiperefreshlayout'],
    status: 'none',
    candidates: [{ name: 'Refresh 组件', kind: 'arkts', note: '下拉刷新按 ArkUI 组件重写' }],
    evidence: ['OHPM 无 SwipeRefreshLayout 等价包'],
    license: { name: 'Apache-2.0', risk: 'low' },
    risk: '手势/刷新状态需重写',
  },
  {
    id: 'androidx.lifecycle',
    groupPrefix: 'androidx.lifecycle',
    imports: ['androidx.lifecycle'],
    status: 'partial',
    candidates: [
      { name: 'Ability 生命周期 + 内存状态容器', kind: 'arkts', note: 'ViewModel 状态可映射为页面/Ability 内状态' },
      { name: 'CoroutineRuntime adapter', kind: 'self-built', note: 'viewModelScope 的取消/调度经 adapter 收窄' },
    ],
    evidence: ['OHPM 无 Lifecycle/ViewModel 等价包', '生命周期回调可映射到 Ability/页面生命周期'],
    license: { name: 'Apache-2.0', risk: 'low' },
    risk: 'ViewModel 作用域/保存状态语义需逐处确认',
  },
  {
    id: 'androidx.preference',
    groupPrefix: 'androidx.preference',
    imports: ['androidx.preference'],
    status: 'partial',
    candidates: [
      { name: 'preferences（系统 API）', kind: 'system', note: 'getPreferences/get/put/flush 可覆盖大多数读写' },
      { name: 'SettingsStore adapter', kind: 'self-built', note: '模板见 templates/kotlin-adapters' },
    ],
    evidence: ['rules/android-equivalence.json：SharedPreferences→preferences.getPreferences'],
    equivalenceKeywords: ['SharedPreferences'],
    license: { name: 'Apache-2.0', risk: 'low' },
    risk: 'PreferenceFragment/XML 声明需改代码配置',
  },
  {
    id: 'androidx.datastore',
    groupPrefix: 'androidx.datastore',
    imports: ['androidx.datastore'],
    status: 'partial',
    candidates: [
      { name: 'preferences / relationalStore', kind: 'system', note: '键值/结构化数据分别落 prefs 或 RDB' },
      { name: '自研 DataStore adapter', kind: 'self-built', note: 'Proto/Flow 语义需手工映射' },
    ],
    evidence: ['OHPM 无 DataStore 等价包'],
    license: { name: 'Apache-2.0', risk: 'low' },
    risk: 'Proto 编解码与 Flow 观察需重写',
  },
  {
    id: 'androidx.annotation',
    groupPrefix: 'androidx.annotation',
    imports: ['androidx.annotation'],
    status: 'auto',
    candidates: [{ name: '无需依赖（注解可删除或换 ohos 注解）', kind: 'none', note: '注解无运行时语义' }],
    evidence: ['注解在转写后可删除；不需要 OHPM 包'],
    license: { name: 'Apache-2.0', risk: 'low' },
    risk: '低：仅编译期注解，删除/替换即可',
  },
  {
    id: 'androidx.profileinstaller',
    groupPrefix: 'androidx.profileinstaller',
    imports: ['androidx.profileinstaller'],
    status: 'auto',
    candidates: [{ name: '无需依赖（删除）', kind: 'none', note: 'Android 启动优化，HarmonyOS 无对应依赖' }],
    evidence: ['OHPM 无等价包；转写后无对应代码'],
    license: { name: 'Apache-2.0', risk: 'low' },
    risk: '低：删除依赖与初始化调用',
  },
  {
    id: 'androidx.core',
    groupPrefix: 'androidx.core',
    imports: ['androidx.core'],
    status: 'partial',
    candidates: [
      { name: '系统 API（util/Ability 等）', kind: 'system', note: 'Core 工具类按用途替换' },
      { name: '自研 Kotlin/TS 工具层', kind: 'self-built', note: '与业务无关的小工具可机械翻译' },
    ],
    evidence: ['OHPM 无 Core-KTX 等价包'],
    license: { name: 'Apache-2.0', risk: 'low' },
    risk: '工具类逐个判断；部分可机械替换',
  },
  {
    id: 'org.jetbrains.kotlinx:kotlinx-coroutines',
    aliases: [
      'org.jetbrains.kotlinx:kotlinx-coroutines-core',
      'org.jetbrains.kotlinx:kotlinx-coroutines-android',
      'org.jetbrains.kotlinx:kotlinx-coroutines-test',
    ],
    imports: ['kotlinx.coroutines'],
    status: 'partial',
    candidates: [
      { name: 'CoroutineRuntime adapter', kind: 'self-built', note: 'templates/kotlin-adapters：launch/withContext/async 语义收窄' },
      { name: 'taskpool / 单线程 async', kind: 'system', note: '真实并发语义需人工确认' },
    ],
    evidence: ['与语言无关的协程语义需 adapter；不能包级替换'],
    license: { name: 'Apache-2.0', risk: 'low' },
    risk: '取消/调度/异常传播语义需逐处确认（boundary 语义风险）',
  },
  {
    id: 'org.jetbrains.kotlinx:kotlinx-serialization-json',
    imports: ['kotlinx.serialization'],
    status: 'none',
    candidates: [
      { name: '@ohos.util.json', kind: 'system', note: 'JSON 解析可替代' },
      { name: '自研序列化模型', kind: 'self-built', note: '@Serializable 生成代码需重写' },
    ],
    evidence: ['OHPM 无 kotlinx.serialization 等价包'],
    license: { name: 'Apache-2.0', risk: 'low' },
    risk: '编译器插件生成的序列化器需重写',
  },
  {
    id: 'org.jetbrains.kotlinx:kotlinx-collections-immutable',
    imports: ['kotlinx.collections.immutable'],
    status: 'none',
    candidates: [{ name: '自研不可变集合包装', kind: 'self-built', note: 'ArkTS 无标准不可变集合，按需封装' }],
    evidence: ['OHPM 无等价包；使用面较窄，可手写替换'],
    license: { name: 'Apache-2.0', risk: 'low' },
    risk: '需手写不可变集合适配',
    manualAction: [
      '把 PersistentList/PersistentMap 等用法替换为普通 Array/Map + 只读约定（按使用点逐处改）',
      '需要结构性共享时，再封装不可变集合工具层（不要逐个类型重写）',
    ],
  },
  {
    id: 'org.jetbrains.kotlin:kotlin-stdlib',
    aliases: ['org.jetbrains.kotlin:kotlin-stdlib', 'org.jetbrains.kotlin:kotlin-stdlib-jdk8'],
    imports: ['kotlin'],
    status: 'auto',
    candidates: [{ name: '无需依赖（转写为 ArkTS 源码）', kind: 'none', note: 'Kotlin 标准库 API 由转写目标语言承接' }],
    evidence: ['源码级迁移后不需要 Kotlin 运行时依赖'],
    license: { name: 'Apache-2.0', risk: 'low' },
    risk: '低：标准库调用随源码转写消失',
  },
  {
    id: 'org.jsoup:jsoup',
    groupPrefix: 'org.jsoup',
    imports: ['org.jsoup'],
    status: 'none',
    candidates: [
      { name: '自研 HTML/XML 解析', kind: 'self-built', note: '无 OHPM 等价包；按使用面手写' },
      { name: '系统 XML 解析（@ohos.xml）', kind: 'system', note: '仅覆盖严格 XML，不覆盖宽松 HTML' },
    ],
    evidence: ['OHPM 无 jsoup 等价包'],
    license: { name: 'MIT', risk: 'low' },
    risk: '选择器/CSS 解析语义需手写',
  },
  {
    id: 'com.google.android.gms',
    groupPrefix: 'com.google.android.gms',
    imports: ['com.google.android.gms'],
    status: 'manual',
    candidates: [],
    evidence: ['OHPM 无 GMS 等价包', 'GMS 为闭源 Google 服务，HarmonyOS 侧无对等 SDK'],
    license: { name: 'proprietary', risk: 'high' },
    risk: 'GMS 能力需替换为 HMS Core/系统 API；不可替换则功能不可迁移',
    blocked: true,
    blockedReason: '闭源服务依赖，无本地等价（不编造替代包）',
    manualAction: [
      '列出实际用到的 GMS 能力（地图/推送/登录/分析/广告）',
      '逐项找 HMS Core/系统 API 替代；找不到则移除该功能并保持 blocked',
    ],
  },
  {
    id: 'com.google.firebase',
    groupPrefix: 'com.google.firebase',
    imports: ['com.google.firebase'],
    status: 'manual',
    candidates: [],
    evidence: ['OHPM 无 Firebase 等价包', 'Firebase 为闭源云服务依赖，HarmonyOS 侧无对等 SDK'],
    license: { name: 'proprietary', risk: 'high' },
    risk: 'Firebase 能力需替换为 HMS Core/自建后端；不可替换则功能不可迁移',
    blocked: true,
    blockedReason: '闭源云服务依赖，无本地等价（不编造替代包）',
    manualAction: [
      '列出实际用到的 Firebase 能力（推送/登录/数据库/分析/崩溃）',
      '逐项找 HMS Core/自建服务替代；找不到则移除该功能并保持 blocked',
    ],
  },
  {
    id: 'junit:junit',
    groupPrefix: 'junit',
    imports: ['junit', 'org.junit'],
    status: 'none',
    candidates: [{ name: 'ohos 测试框架', kind: 'system', note: '测试代码需按目标测试框架重写；不影响主包' }],
    evidence: ['测试依赖不进入 HAP 运行时'],
    license: { name: 'EPL-1.0', risk: 'medium' },
    risk: '如继续分发测试源码，需复核 EPL 义务',
    manualAction: [
      '主包迁移不需要改测试依赖；先确认测试是否随交付',
      '需要保留测试时，按 ohos 测试框架重写用例（不进入 HAP 运行时）',
    ],
  },
];


/* ---------------------------------------------------------------- 确定性归类（AndroidX / 平台 / 第三方） */

interface KnowledgeClassification {
  status: Status;
  candidates: Candidate[];
  evidence: string[];
  license: { name: string; risk: LicenseRisk };
  risk: string;
  actions: string[];
  by: string;
}

function cls(
  status: Status,
  by: string,
  candidates: Candidate[],
  evidence: string[],
  license: { name: string; risk: LicenseRisk },
  risk: string,
  actions: string[],
): KnowledgeClassification {
  return { status, by, candidates, evidence, license, risk, actions };
}

function cand(name: string, kind: Candidate['kind'], note: string): Candidate {
  return { name, kind, note };
}

const APACHE = { name: 'Apache-2.0', risk: 'low' as LicenseRisk };

/** AndroidX：已知组给具体候选；其余按“无 OHPM 等价”归 none（不假装可转）。 */
const ANDROIDX_RULES: Array<{ match: string; classification: KnowledgeClassification }> = [
  {
    match: 'androidx.media3',
    classification: cls('none', '内置 AndroidX 表（media）', [cand('@ohos.multimedia.media（AVPlayer）', 'system', '播放器/媒体会话需重写')], ['OHPM 无 AndroidX Media3 等价包', 'AndroidX 仅在 Android 平台可用'], APACHE, '媒体管线语义不同，必须按使用点重写', ['把 ExoPlayer/MediaSession 用法替换为 AVPlayer 或自研播放器', '字幕/DRM/轨道选择等能力逐项确认']),
  },
  {
    match: 'androidx.navigation',
    classification: cls('none', '内置 AndroidX 表（navigation）', [cand('ArkUI Router / Navigation', 'arkts', '页面栈/路由参数按 ArkUI 重写')], ['OHPM 无 Navigation/Navigation3 等价包'], APACHE, '导航图/返回栈/深链语义需重写', ['把 NavHost/route 定义改为 ArkUI 页面路由或 Navigation', '参数传递与返回结果按 ArkUI 约定改写']),
  },
  {
    match: 'androidx.biometric',
    classification: cls('partial', '内置 AndroidX 表（biometric）', [cand('@ohos.userIAM.userAuth', 'system', '指纹/人脸认证可覆盖主路径')], ['部分 API 可映射到 userAuth；UI/错误码需重写'], APACHE, '认证类型/回调/错误码需逐项映射', ['把 BiometricPrompt 调用替换为 userAuth 认证流程', '错误码与重试策略按 userAuth 重写']),
  },
  {
    match: 'androidx.collection',
    classification: cls('partial', '内置 AndroidX 表（collection）', [cand('自研 ArrayMap/SparseArray 工具', 'self-built', '跨度小，可机械翻译')], ['无 OHPM 包；数据结构可手写'], APACHE, '容器类型可逐个替换', ['按使用点把 ArrayMap/SparseArray 换成 Map/数组工具']),
  },
  {
    match: 'androidx.palette',
    classification: cls('none', '内置 AndroidX 表（palette）', [cand('自研取色算法', 'self-built', '按像素采样实现')], ['OHPM 无 Palette 等价包'], APACHE, '取色算法需自研', ['把 Palette 取色改为自研像素采样（或设计侧给定色）']),
  },
  {
    match: 'androidx.benchmark',
    classification: cls('none', '内置 AndroidX 表（benchmark）', [cand('删除（基准测试专用）', 'none', '不进入 HAP 运行时')], ['Android 基准测试库，无 HarmonyOS 等价'], APACHE, '测试专用，主包无需迁移', ['从主包移除该依赖与测试初始化']),
  },
  {
    match: 'androidx.test',
    classification: cls('none', '内置 AndroidX 表（test）', [cand('ohos 测试框架', 'system', '测试代码按目标框架重写')], ['AndroidX Test 只用于 Android 测试'], APACHE, '测试代码不进入 HAP', ['主包移除测试依赖；需要时按 ohos 测试框架重写']),
  },
  {
    match: 'androidx.viewpager2',
    classification: cls('none', '内置 AndroidX 表（viewpager2）', [cand('Swiper', 'arkts', '分页/滑动按 ArkUI 重写')], ['OHPM 无 ViewPager2 等价包'], APACHE, '分页/复用逻辑需重写', ['把 ViewPager2 + Adapter 改为 Swiper/LazyForEach']),
  },
  {
    match: 'androidx.webkit',
    classification: cls('partial', '内置 AndroidX 表（webkit）', [cand('@ohos.web.webview', 'system', 'WebView 可覆盖基础加载/JS 注入')], ['WebView 能力有系统替代，但 API 不一一对应'], APACHE, 'WebView 设置/拦截/JS 桥需逐项映射', ['把 WebViewClient/WebChromeClient 用法映射到 webview 生命周期回调']),
  },
  {
    match: 'androidx.media',
    classification: cls('none', '内置 AndroidX 表（media）', [cand('@ohos.multimedia.media', 'system', '播放/音频焦点按系统 API 重写')], ['OHPM 无 androidx.media 等价包'], APACHE, '媒体兼容层需重写', ['把 MediaSessionCompat/MediaBrowser 用法替换为系统媒体 API']),
  },
  {
    match: 'androidx.documentfile',
    classification: cls('partial', '内置 AndroidX 表（documentfile）', [cand('picker + @ohos.file.fs', 'system', '文件选择与沙箱复制')], ['DocumentFile 可映射为 picker/文件 API；权限模型不同'], APACHE, 'URI 权限与目录遍历需重写', ['把 DocumentFile 读写改为 picker 选择 + fileIo 复制']),
  },
  {
    match: 'androidx.startup',
    classification: cls('auto', '内置 AndroidX 表（startup）', [cand('Ability onCreate 初始化', 'arkts', '初始化器按依赖顺序显式调用')], ['无需 OHPM 包；初始化改为显式调用'], APACHE, '低：初始化顺序显式化即可', ['删除 Startup 依赖；在 Ability/入口按顺序调用原 Initializer']),
  },
  {
    match: 'androidx.viewbinding',
    classification: cls('none', '内置 AndroidX 表（viewbinding）', [cand('ArkUI 组件引用', 'arkts', '无生成式 ViewBinding，直接持有组件')], ['OHPM 无 ViewBinding 等价包'], APACHE, '生成代码不可迁移', ['删除 ViewBinding 生成代码；按 ArkUI 组件引用重写']),
  },
];

function classifyAndroidx(group: string): KnowledgeClassification {
  let best: { match: string; classification: KnowledgeClassification } | null = null;
  for (const rule of ANDROIDX_RULES) {
    if ((group === rule.match || group.startsWith(rule.match + '.')) && (best === null || rule.match.length > best.match.length)) best = rule;
  }
  if (best !== null) return best.classification;
  return cls(
    'none',
    '内置 AndroidX 表（通用）',
    [cand('ArkTS 重写 / 系统 API', 'arkts', 'AndroidX 无 OHPM 等价包，按使用点重写')],
    ['OHPM 无该 AndroidX 库等价包', 'AndroidX 是 Android 专用库'],
    APACHE,
    '无包级替换；按使用点重写或删除',
    ['按使用点把该 AndroidX 库 API 改为系统 API/自研实现', '若模块整体是 UI/Android 专用，评估删除该功能'],
  );
}

const PLATFORM_RULES: Record<string, { status: Status; candidates: Candidate[]; risk: string; actions: string[] }> = {
  'android.app': { status: 'partial', candidates: [cand('UIAbility', 'arkts', 'Activity/Service 生命周期改 Ability')], risk: '生命周期/任务栈需重写', actions: ['把 Activity/Service 用法改为 UIAbility/ServiceExtension'] },
  'android.content': { status: 'partial', candidates: [cand('AbilityContext + picker', 'system', 'Context/Intent/ContentResolver 有对应系统 API')], risk: 'Intent/权限/URI 模型不同', actions: ['把 Context/Intent 用法改为 AbilityContext 与显式 Want'] },
  'android.os': { status: 'partial', candidates: [cand('@ohos.base / @ohos.app.ability', 'system', 'Bundle/Handler/Process 有系统对应')], risk: '消息循环/进程模型不同', actions: ['把 Handler/Looper 改为任务/事件机制；Bundle 改为 Record'] },
  'android.graphics': { status: 'partial', candidates: [cand('Canvas / drawing', 'arkts', '绘图 API 映射到 ArkUI Canvas')], risk: '绘制坐标系/字体度量需重写', actions: ['把 Canvas/Paint/Bitmap 用法改为 ArkUI 绘制 API'] },
  'android.util': { status: 'partial', candidates: [cand('系统 API + 自研工具', 'system', 'Log/SparseArray/DisplayMetrics 有替代')], risk: '工具类逐个映射', actions: ['Log 改 hilog；SparseArray 等改自研/Map'] },
  'android.net': { status: 'partial', candidates: [cand('@ohos.net.http / connection', 'system', 'HTTP/网络状态有对应')], risk: '请求/连接语义不同', actions: ['把 HttpURLConnection/ConnectivityManager 改为系统网络 API'] },
  'android.view': { status: 'none', candidates: [cand('ArkUI 组件', 'arkts', 'View 体系不能用包替换')], risk: '必须重写 UI', actions: ['按 ArkUI 组件重写布局/触摸/焦点逻辑', '不要尝试用系统 API 机械替换 View 类'] },
  'android.widget': { status: 'none', candidates: [cand('ArkUI 组件', 'arkts', '控件按 ArkUI 重写')], risk: '必须重写 UI', actions: ['把控件用法逐项改为 ArkUI 组件'] },
  'android.text': { status: 'partial', candidates: [cand('@ohos.i18n / ArkUI Text', 'system', '文本工具/输入过滤有部分对应')], risk: '测量/输入过滤语义不同', actions: ['把 TextUtils/InputFilter 改为 ArkUI/i18n 对应能力'] },
  'android.webkit': { status: 'partial', candidates: [cand('@ohos.web.webview', 'system', 'WebView 基础能力可映射')], risk: 'JS 桥/拦截需重写', actions: ['把 WebView/JS 注入改为 webview 组件与 runJavaScript'] },
  'android.provider': { status: 'none', candidates: [cand('picker/沙箱 API', 'system', 'ContentProvider/MediaStore 无直接对应')], risk: '数据共享模型不同', actions: ['把 ContentResolver/MediaStore 读写改为 picker + 沙箱复制'] },
  'android.media': { status: 'partial', candidates: [cand('@ohos.multimedia.media', 'system', '播放/录音有系统 API')], risk: '媒体会话/焦点语义不同', actions: ['把 MediaPlayer/MediaRecorder 改为系统媒体 API'] },
  'android.database': { status: 'partial', candidates: [cand('@ohos.data.relationalStore', 'system', 'SQLite 访问可映射 RdbStore')], risk: 'Cursor/事务细节需重写', actions: ['把 SQLiteDatabase/Cursor 改为 relationalStore 的 executeSql/querySql'] },
  'android.animation': { status: 'partial', candidates: [cand('animateTo / ArkUI 动画', 'arkts', '属性动画可映射')], risk: '插值/时序需重写', actions: ['把 ObjectAnimator/ValueAnimator 改为 animateTo'] },
  'android.speech': { status: 'partial', candidates: [cand('@ohos.ai.speechRecognizer', 'system', '语音识别有系统 API')], risk: '模型/回调语义不同', actions: ['把 SpeechRecognizer 改为系统语音识别'] },
  'android.system': { status: 'partial', candidates: [cand('@ohos.file.fs / 系统 API', 'system', 'Os/ParcelFileDescriptor 有对应')], risk: '底层句柄语义需确认', actions: ['把 Os 类调用改为 fileIo/系统能力'] },
  'android.support': { status: 'none', candidates: [cand('删除（旧 support 库）', 'none', '已被 AndroidX 取代')], risk: '旧库直接删除/替换', actions: ['删除 support 依赖与引用；功能缺失处改 AndroidX→ArkUI'] },
  'android.hardware': { status: 'partial', candidates: [cand('@ohos.sensor', 'system', '传感器有系统 API')], risk: '传感器列表/频率语义不同', actions: ['把 SensorManager 用法改为 sensor 模块'] },
  'android.location': { status: 'partial', candidates: [cand('@ohos.geoLocationManager', 'system', '定位有系统 API')], risk: '权限/回调有差异', actions: ['把 LocationManager 改为 geoLocationManager'] },
  'android.nfc': { status: 'partial', candidates: [cand('@ohos.nfc', 'system', 'NFC 有系统能力')], risk: '标签协议需确认', actions: ['按 NFC 场景改用系统 nfc 能力'] },
  'android.bluetooth': { status: 'partial', candidates: [cand('@ohos.bluetooth', 'system', '蓝牙有系统 API')], risk: 'GATT/配对流程不同', actions: ['把 BluetoothAdapter/Gatt 用法改为蓝牙模块 API'] },
  'android.security': { status: 'partial', candidates: [cand('@ohos.security.cryptoFramework', 'system', '密钥/证书有系统能力')], risk: 'KeyStore 模型不同', actions: ['把 KeyStore/证书用法改为 cryptoFramework'] },
  'android.telephony': { status: 'partial', candidates: [cand('@ohos.telephony', 'system', '电话/网络信息有系统 API')], risk: '权限/能力不同', actions: ['按使用面改用 telephony 模块'] },
  'android.opengl': { status: 'none', candidates: [cand('ArkUI 3D/自研渲染', 'arkts', '无直接 GL 包替换')], risk: '渲染管线需重写', actions: ['评估改用 ArkUI 绘制/渲染能力；复杂场景需自研'] },
  'android.renderscript': { status: 'none', candidates: [cand('自研计算/图形实现', 'self-built', 'RenderScript 已废弃')], risk: '计算管线需重写', actions: ['把 RenderScript 计算改自研或 ArkUI 绘制'] },
  'android.gesture': { status: 'none', candidates: [cand('ArkUI 手势', 'arkts', '手势识别按 ArkUI 重写')], risk: '手势库语义不同', actions: ['把 GestureDetector 用法改为 ArkUI 手势绑定'] },
  'android.appwidget': { status: 'none', candidates: [cand('ArkUI 卡片', 'arkts', '桌面卡片按 HarmonyOS 卡片重写')], risk: '卡片模型不同', actions: ['评估是否保留卡片；保留则按卡片规范重写'] },
  'android.inputmethodservice': { status: 'partial', candidates: [cand('输入法扩展', 'arkts', '输入法框架不同')], risk: '输入法服务需重写', actions: ['按 HarmonyOS 输入法扩展重写服务'] },
  'android.accessibilityservice': { status: 'partial', candidates: [cand('无障碍扩展', 'arkts', '无障碍框架不同')], risk: '无障碍 API 差异大', actions: ['按 HarmonyOS 无障碍能力重写'] },
  'android.print': { status: 'none', candidates: [cand('系统打印服务', 'system', '无直接等价，按需自研')], risk: '打印模型不同', actions: ['评估删除打印功能或改用系统打印服务'] },
  'android.sax': { status: 'partial', candidates: [cand('@ohos.xml', 'system', 'SAX 解析有系统 XML 能力')], risk: '解析器行为差异', actions: ['把 SAX 解析改为 @ohos.xml'] },
  'android.service': { status: 'partial', candidates: [cand('ServiceExtension/系统服务', 'system', '服务模型有对应')], risk: '生命周期不同', actions: ['按能力类型改用 ServiceExtension 或系统服务'] },
  'android.Manifest': { status: 'partial', candidates: [cand('module.json5 权限', 'system', 'Manifest 权限改配置')], risk: '权限模型不同', actions: ['把 Manifest 权限声明改为 module.json5 requestPermissions'] },
};

function classifyPlatform(group: string): KnowledgeClassification {
  if (group === 'android.support' || group.startsWith('android.support.')) {
    return cls('none', '内置平台表（support）', [cand('删除/改 ArkUI', 'none', '旧 support 库')], ['Android support 库无 HarmonyOS 对应'], { name: 'Apache-2.0', risk: 'low' }, '旧库引用需清理', ['删除 support 依赖与 import；功能缺失处按 ArkUI 重写']);
  }
  const second = group === 'android' ? '' : group.split('.')[1] ?? '';
  const key = second === '' ? 'android' : 'android.' + second;
  const rule = PLATFORM_RULES[key];
  if (rule !== undefined) {
    return cls(rule.status, '内置平台 API 表（' + key + '）', rule.candidates, ['Android 平台 API（非 Gradle 依赖）', '按源码级 API 映射处理'], { name: 'OHOS platform', risk: 'low' }, rule.risk, rule.actions);
  }
  return cls('partial', '内置平台 API 表（通用）', [cand('对应系统 API + 自研', 'system', '平台能力通常有系统替代')], ['Android 平台 API（非 Gradle 依赖）'], { name: 'OHOS platform', risk: 'low' }, '逐类确认系统 API 映射', ['按使用点查系统 API；无对等能力时自研']);
}

const THIRD_PARTY_RULES: Array<{ match: string; classification: KnowledgeClassification }> = [
  { match: 'cn.hutool', classification: cls('partial', '内置第三方表（hutool）', [cand('@ohos.security.cryptoFramework', 'system', '加密/摘要可覆盖常用能力')], ['OHPM 无 Hutool 等价包'], { name: 'MPL-2.0', risk: 'medium' }, '工具类逐个替换', ['把 Hutool 加密/摘要调用改为 cryptoFramework', '许可证需复核（MPL-2.0）']) },
  { match: 'cn.wanghaomiao', classification: cls('none', '内置第三方表（JsoupXpath）', [cand('自研 XPath/选择器', 'self-built', '依赖 jsoup 的解析结果')], ['OHPM 无 JsoupXpath 等价包'], { name: 'Apache-2.0', risk: 'low' }, 'XPath 选择器需自研', ['把 XPath 查询改为手写选择器逻辑']) },
  { match: 'com.android.tools', classification: cls('auto', '内置第三方表（desugar）', [cand('删除（构建期专用）', 'none', 'desugar 是构建期依赖')], ['构建期依赖，不进入运行时'], APACHE, '低：构建配置删除即可', ['删除 desugar 依赖与 coreLibraryDesugaring 配置']) },
  { match: 'com.caverock', classification: cls('partial', '内置第三方表（androidsvg）', [cand('ArkUI Image(svg)', 'arkts', 'SVG 显示可走 Image 资源')], ['OHPM 无 Androidsvg 等价包'], APACHE, 'SVG 渲染细节有差异', ['把 SVG 渲染改为 Image + 资源或自研解析']) },
  { match: 'com.github.bumptech.glide', classification: cls('none', '内置第三方表（glide）', [cand('ArkUI Image + 自研图片加载', 'arkts', '图片加载/缓存需重写')], ['OHPM 无 Glide 等价包'], APACHE, '图片加载器需重写', ['把 Glide 加载改为 ArkUI Image + 自研缓存']) },
  { match: 'com.github.qoqa', classification: cls('none', '内置第三方表（glide-svg）', [cand('ArkUI Image(svg)', 'arkts', '复用图像加载改造')], ['依赖 Glide，无 OHPM 等价'], APACHE, '随 Glide 替换一起处理', ['删除该依赖；SVG 走 Image 资源']) },
  { match: 'com.github.Moriafly', classification: cls('none', '内置第三方表（LyricViewX）', [cand('自研歌词组件', 'self-built', '歌词滚动/高亮需重写')], ['OHPM 无 LyricViewX 等价包'], { name: 'MIT', risk: 'low' }, 'UI 组件需重写', ['按 ArkUI 自研歌词滚动组件']) },
  { match: 'com.github.jenly1314', classification: cls('partial', '内置第三方表（zxing-lite）', [cand('@kit.ScanKit', 'system', '扫码有系统能力')], ['扫码可映射系统能力；生成二维码需自研'], APACHE, '扫码/生成能力部分覆盖', ['把扫码改为 ScanKit；二维码生成自研']) },
  { match: 'com.github.liuyueyi', classification: cls('partial', '内置第三方表（quick-transfer）', [cand('自研转写工具', 'self-built', '中文转写逻辑可手写')], ['OHPM 无等价包'], APACHE, '转换表/算法需手写', ['把中文转换逻辑改为自研工具函数']) },
  { match: 'com.github.michaellee123', classification: cls('none', '内置第三方表（LiveEventBus）', [cand('自研事件总线', 'self-built', '发布订阅可手写')], ['OHPM 无 LiveEventBus 等价包'], APACHE, '事件总线需自研', ['用 EventHub/自研发布订阅替换']) },
  { match: 'com.github.skydoves', classification: cls('none', '内置第三方表（colorpicker-compose）', [cand('ArkUI 取色组件', 'arkts', '取色 UI 需重写')], ['OHPM 无该 Compose 组件等价包'], APACHE, 'UI 组件需重写', ['按 ArkUI 自研取色组件']) },
  { match: 'com.google.accompanist', classification: cls('none', '内置第三方表（accompanist）', [cand('ArkUI 对应能力', 'arkts', 'Compose 辅助库无等价')], ['OHPM 无 Accompanist 等价包'], APACHE, 'UI/权限辅助需重写', ['按功能逐个改为 ArkUI/系统 API']) },
  { match: 'com.google.android.flexbox', classification: cls('none', '内置第三方表（flexbox）', [cand('ArkUI Flex', 'arkts', '弹性布局按 ArkUI 重写')], ['OHPM 无 Flexbox 等价包'], APACHE, '布局重写', ['把 FlexboxLayout 改为 ArkUI Flex 布局']) },
  { match: 'com.google.protobuf', classification: cls('none', '内置第三方表（protobuf）', [cand('自研序列化', 'self-built', 'protobuf codegen 不可迁移')], ['OHPM 无 protobuf-javalite 等价包'], APACHE, '序列化代码生成器需替换', ['把 protobuf DTO 改为手写序列化或 JSON']) },
  { match: 'com.jakewharton.timber', classification: cls('partial', '内置第三方表（timber）', [cand('hilog + 自研封装', 'system', '日志 API 可映射')], ['日志门面可映射到 hilog'], APACHE, '日志封装可机械替换', ['把 Timber 调用替换为 hilog 封装']) },
  { match: 'com.jaredrummler', classification: cls('none', '内置第三方表（colorpicker）', [cand('ArkUI 取色组件', 'arkts', '取色 UI 重写')], ['OHPM 无该取色组件等价包'], APACHE, 'UI 组件需重写', ['按 ArkUI 自研取色组件']) },
  { match: 'com.jayway.jsonpath', classification: cls('none', '内置第三方表（jsonpath）', [cand('自研 JSONPath', 'self-built', '路径查询可手写')], ['OHPM 无 JsonPath 等价包'], APACHE, 'JSONPath 语法需自研子集', ['把常用 JSONPath 查询改为手写取值']) },
  { match: 'com.louiscad.splitties', classification: cls('none', '内置第三方表（splitties）', [cand('删除/自研 Android 工具', 'none', 'Android 专用工具集')], ['OHPM 无 Splitties 等价包'], APACHE, 'Android 专属工具，需删除或重写', ['把用到的工具函数改为系统 API/自研']) },
  { match: 'com.materialkolor', classification: cls('none', '内置第三方表（material-kolor）', [cand('ArkUI 主题色', 'arkts', '动态取色按 ArkUI 重写')], ['OHPM 无 MaterialKolor 等价包'], APACHE, '主题算法需自研', ['按设计规范自研主题色生成']) },
  { match: 'com.mikepenz', classification: cls('none', '内置第三方表（aboutlibraries）', [cand('自研关于页', 'self-built', '许可证列表静态生成')], ['OHPM 无该库等价包'], APACHE, '关于页需自研', ['静态生成依赖许可证列表页面']) },
  { match: 'dev.chrisbanes.haze', classification: cls('none', '内置第三方表（haze）', [cand('ArkUI 模糊效果', 'arkts', '背景模糊按 ArkUI 实现')], ['OHPM 无 Haze 等价包'], APACHE, '模糊/组合效果需重写', ['用 ArkUI 模糊/backdrop 能力实现']) },
  { match: 'io.coil-kt', classification: cls('none', '内置第三方表（coil）', [cand('ArkUI Image + 自研加载', 'arkts', 'Coil 图片管线需重写')], ['OHPM 无 Coil 等价包'], APACHE, '图片加载/缓存需重写', ['把 AsyncImage 改为 Image + 自研加载缓存']) },
  { match: 'io.github.feice11', classification: cls('none', '内置第三方表（mochi）', [cand('ArkUI 自研组件', 'arkts', 'Compose UI 库')], ['OHPM 无该 Compose UI 库等价包'], APACHE, 'UI 组件重写', ['按设计自研 ArkUI 组件']) },
  { match: 'io.github.kyant0', classification: cls('none', '内置第三方表（kyant）', [cand('ArkUI 自研组件', 'arkts', 'Compose UI 库')], ['OHPM 无该 Compose UI 库等价包'], APACHE, 'UI 组件重写', ['按设计自研 ArkUI 组件']) },
  { match: 'io.insert-koin', classification: cls('partial', '内置第三方表（koin）', [cand('自研 DI/Ability 注入', 'self-built', 'get/inject 可收窄为显式构造')], ['OHPM 无 Koin 等价包；DI 可手写'], APACHE, 'DI 注册/作用域需重写', ['把 module 注册改为显式工厂/单例', '把 koinInject/koinViewModel 改为构造注入']) },
  { match: 'org.koin', classification: cls('partial', '内置第三方表（koin）', [cand('自研 DI/Ability 注入', 'self-built', 'get/inject 可收窄为显式构造')], ['OHPM 无 Koin 等价包；DI 可手写'], APACHE, 'DI 注册/作用域需重写', ['把 module 注册改为显式工厂/单例']) },
  { match: 'io.ktor', classification: cls('none', '内置第三方表（ktor）', [cand('@ohos.net.http / rcp', 'system', 'HTTP 客户端可替换；服务端无对应')], ['OHPM 无 Ktor 等价包'], APACHE, '客户端可替换，服务端需自研', ['把 Ktor client 调用改为 @ohos.net.http/rcp', 'Ktor server 代码评估删除/自研']) },
  { match: 'io.noties.markwon', classification: cls('none', '内置第三方表（markwon）', [cand('自研 Markdown 渲染', 'self-built', '富文本按 ArkUI 自研')], ['OHPM 无 Markwon 等价包'], APACHE, 'Markdown 渲染需自研', ['把 Markdown 渲染改为自研解析 + ArkUI 富文本']) },
  { match: 'me.saket.telephoto', classification: cls('none', '内置第三方表（telephoto）', [cand('ArkUI 图片缩放', 'arkts', '缩放/拖拽需重写')], ['OHPM 无 Telephoto 等价包'], APACHE, '手势/缩放组件重写', ['用 ArkUI 手势 + Image 实现缩放查看']) },
  { match: 'me.zhanghai.android.libarchive', classification: cls('none', '内置第三方表（libarchive）', [cand('自研解压', 'self-built', '归档格式支持需实现')], ['OHPM 无 libarchive 等价包'], APACHE, '解压格式支持需自研', ['把压缩包读取改为自研/系统解压能力']) },
  { match: 'me.ag2s', classification: cls('none', '内置第三方表（markdown 渲染）', [cand('自研 Markdown 渲染', 'self-built', '按使用点重写')], ['OHPM 无该 Markdown 组件等价包'], APACHE, '渲染组件需重写', ['把 Markdown 组件改为自研 ArkUI 渲染']) },
  { match: 'org.apache.commons', classification: cls('partial', '内置第三方表（commons）', [cand('自研/系统工具', 'self-built', '常用字符串/文本工具可手写')], ['OHPM 无 Commons 等价包'], APACHE, '工具函数逐个替换', ['把 StringUtils/文本工具调用替换为自研函数']) },
  { match: 'org.jetbrains.kotlinx:kotlinx-datetime', classification: cls('partial', '内置第三方表（kotlinx-datetime）', [cand('Date/Intl/自研', 'system', '时间类型可映射')], ['OHPM 无 kotlinx-datetime 等价包'], APACHE, '时区/格式化语义需确认', ['把 Instant/LocalDate 用法改为 Date/Intl']) },
  { match: 'org.jetbrains.markdown', classification: cls('none', '内置第三方表（markdown-jvm）', [cand('自研 Markdown 解析', 'self-built', '按使用面实现子集')], ['OHPM 无 markdown-jvm 等价包'], APACHE, 'Markdown 解析需自研', ['把 markdown 解析改为自研子集']) },
  { match: 'org.mozilla', classification: cls('none', '内置第三方表（rhino/javascript）', [cand('自研 JS 执行/替换', 'self-built', '无 JS 引擎等价包')], ['OHPM 无 Rhino 等价包'], { name: 'MPL-2.0', risk: 'medium' }, '脚本引擎不可直接迁移', ['评估脚本是否可静态化；否则自研/移除', '许可证需复核（MPL-2.0）']) },
  { match: 'org.robolectric', classification: cls('none', '内置第三方表（robolectric）', [cand('ohos 测试框架', 'system', '测试代码按目标框架重写')], ['Robolectric 是 Android 测试专用'], { name: 'MIT', risk: 'low' }, '测试专用，主包无需迁移', ['主包移除测试依赖；需要时用 ohos 测试框架重写']) },
  { match: 'org.json', classification: cls('partial', '内置第三方表（org.json）', [cand('@ohos.util.json', 'system', 'JSON 解析/序列化可映射')], ['JSON API 语义相近，可逐点替换'], { name: 'JSON', risk: 'low' }, 'API 逐点替换', ['把 JSONObject/JSONArray 改为 @ohos.util.json']) },
  { match: 'org.xmlpull', classification: cls('partial', '内置第三方表（xmlpull）', [cand('@ohos.xml', 'system', 'XML 解析可映射')], ['解析器 API 不同'], { name: 'Apache-2.0', risk: 'low' }, '解析器逐点替换', ['把 XmlPullParser 改为 @ohos.xml']) },
  { match: 'org.w3c.dom', classification: cls('partial', '内置第三方表（DOM）', [cand('@ohos.xml', 'system', 'DOM 解析有系统能力')], ['DOM API 差异需适配'], { name: 'W3C', risk: 'low' }, 'DOM 操作需适配', ['把 org.w3c.dom 用法改为 @ohos.xml DOM']) },
  { match: 'kotlinx.parcelize', classification: cls('partial', '内置第三方表（parcelize）', [cand('自研序列化', 'self-built', 'Parcelable 生成代码需重写')], ['OHPM 无 Parcelize 等价包'], APACHE, '生成代码不可迁移', ['把 @Parcelize 改为手写序列化']) },
  { match: 'org.intellij.lang', classification: cls('auto', '内置第三方表（annotations）', [cand('删除（注解）', 'none', '注解无运行时语义')], ['仅编译期注解'], APACHE, '低：删除注解即可', ['删除 import 与注解']) },
  { match: 'org.chromium.net', classification: cls('none', '内置第三方表（cronet）', [cand('@ohos.net.http / rcp', 'system', '网络请求可替换')], ['OHPM 无 Cronet 等价包'], APACHE, '网络栈替换', ['把 Cronet 调用改为系统网络 API']) },
  { match: 'com.google.zxing', classification: cls('partial', '内置第三方表（zxing）', [cand('@kit.ScanKit', 'system', '扫码有系统能力')], ['扫码可映射；生成需自研'], APACHE, '扫码/生成能力部分覆盖', ['把扫码改为 ScanKit；二维码生成自研']) },
  { match: 'com.jeremyliao', classification: cls('none', '内置第三方表（LiveEventBus）', [cand('EventHub/自研', 'system', '发布订阅可替换')], ['OHPM 无 LiveEventBus 等价包'], APACHE, '事件总线需重写', ['用 EventHub/自研发布订阅替换']) },
  { match: 'top.yukonga', classification: cls('none', '内置第三方表（miuix）', [cand('ArkUI 自研组件', 'arkts', 'Compose UI 库')], ['OHPM 无 miuix 等价包'], APACHE, 'UI 组件重写', ['按设计自研 ArkUI 组件']) },
  { match: 'ui.feice.mochi', classification: cls('none', '内置第三方表（mochi）', [cand('ArkUI 自研组件', 'arkts', 'Compose UI 库')], ['OHPM 无 mochi 等价包'], APACHE, 'UI 组件重写', ['按设计自研 ArkUI 组件']) },
  { match: 'sh.calvin.reorderable', classification: cls('none', '内置第三方表（reorderable）', [cand('ArkUI 拖拽排序', 'arkts', '拖拽排序需重写')], ['OHPM 无 Reorderable 等价包'], APACHE, '拖拽交互需重写', ['用 ArkUI 拖拽/列表手势实现']) },
  { match: 'okio', classification: cls('none', '内置第三方表（okio）', [cand('@ohos.file.fs/stream', 'system', 'IO 流可映射')], ['OHPM 无 Okio 等价包'], APACHE, 'IO 抽象需重写', ['把 Okio Source/Sink 改为 fileIo/流']) },
  { match: 'splitties', classification: cls('none', '内置第三方表（splitties）', [cand('删除/自研', 'none', 'Android 专用工具集')], ['OHPM 无 Splitties 等价包'], APACHE, 'Android 专属工具需删除/重写', ['把用到的工具函数改为系统 API/自研']) },
  { match: 'timber', classification: cls('partial', '内置第三方表（timber）', [cand('hilog 封装', 'system', '日志 API 可映射')], ['日志门面可映射'], APACHE, '日志封装可机械替换', ['把 Timber 调用改为 hilog 封装']) },
  { match: 'coil3', classification: cls('none', '内置第三方表（coil）', [cand('ArkUI Image + 自研加载', 'arkts', 'Coil 图片管线需重写')], ['OHPM 无 Coil 等价包'], APACHE, '图片加载/缓存需重写', ['把 AsyncImage 改为 Image + 自研加载缓存']) },
  { match: 'com.kyant', classification: cls('none', '内置第三方表（kyant）', [cand('ArkUI 自研组件', 'arkts', 'Compose UI 库')], ['OHPM 无该 Compose UI 库等价包'], APACHE, 'UI 组件重写', ['按设计自研 ArkUI 组件']) },
  { match: 'com.bumptech.glide', classification: cls('none', '内置第三方表（glide）', [cand('ArkUI Image + 自研图片加载', 'arkts', '图片加载/缓存需重写')], ['OHPM 无 Glide 等价包'], APACHE, '图片加载器需重写', ['把 Glide 加载改为 ArkUI Image + 自研缓存']) },
  { match: 'com.google.mlkit', classification: cls('partial', '内置第三方表（ML Kit）', [cand('@kit.CoreVisionKit / AI Kit', 'system', '文字识别/人脸等有系统能力')], ['ML Kit 无 OHPM 等价包；部分能力有系统替代'], APACHE, '模型/能力需逐项映射', ['按使用能力改用 Core Vision/AI Kit；无替代则自研']) },
  { match: 'com.google.android', classification: cls('none', '内置第三方表（Android-only）', [cand('ArkUI/系统 API 重写', 'arkts', 'Android 专属，无 OHPM 等价')], ['OHPM 无该 Android 库等价包'], APACHE, 'Android 专属组件需重写', ['按使用点改为 ArkUI/系统 API；无用时删除']) },
  { match: 'com.king.camera', classification: cls('partial', '内置第三方表（CameraX 封装）', [cand('@ohos.multimedia.camera', 'system', '相机采集有系统能力')], ['相机能力可系统实现，封装 API 需重写'], APACHE, '相机控制/预览需重写', ['把相机封装改为系统 camera 能力']) },
  { match: 'com.king.zxing', classification: cls('partial', '内置第三方表（zxing）', [cand('@kit.ScanKit', 'system', '扫码有系统能力')], ['扫码可映射；生成需自研'], APACHE, '扫码/生成能力部分覆盖', ['把扫码改为 ScanKit；二维码生成自研']) },
  { match: 'ai.onnxruntime', classification: cls('none', '内置第三方表（ONNX Runtime）', [cand('自研推理/云侧推理', 'self-built', '端侧推理需自研或系统 AI Kit')], ['OHPM 无 ONNX Runtime 等价包'], { name: 'MIT', risk: 'low' }, '推理运行时不可直接迁移', ['评估模型能否用系统 AI Kit；否则自研/云侧']) },
  { match: 'me.zhanghai.android', classification: cls('none', '内置第三方表（libarchive）', [cand('自研解压', 'self-built', '归档格式支持需实现')], ['OHPM 无 libarchive 等价包'], APACHE, '解压格式支持需自研', ['把压缩包读取改为自研/系统解压能力']) },
  { match: 'org.seimicrawler', classification: cls('none', '内置第三方表（JsoupXpath）', [cand('自研 XPath/选择器', 'self-built', '依赖 jsoup 解析结果')], ['OHPM 无 JsoupXpath 等价包'], APACHE, 'XPath 选择器需自研', ['把 XPath 查询改为手写选择器逻辑']) },
  { match: 'org.chromium', classification: cls('none', '内置第三方表（chromium/cronet）', [cand('@ohos.net.http / rcp', 'system', '网络请求可替换')], ['OHPM 无 Cronet/Chromium 等价包'], APACHE, '网络栈替换', ['把 Cronet/Chromium 调用改为系统网络 API']) },
  { match: 'kotlinx.datetime', classification: cls('partial', '内置第三方表（kotlinx-datetime）', [cand('Date/Intl/自研', 'system', '时间类型可映射')], ['OHPM 无 kotlinx-datetime 等价包'], APACHE, '时区/格式化语义需确认', ['把 Instant/LocalDate 用法改为 Date/Intl']) },
  { match: 'org.jetbrains:markdown', classification: cls('none', '内置第三方表（markdown-jvm）', [cand('自研 Markdown 解析', 'self-built', '按使用面实现子集')], ['OHPM 无 markdown-jvm 等价包'], APACHE, 'Markdown 解析需自研', ['把 markdown 解析改为自研子集']) },
  { match: 'org.intellij.markdown', classification: cls('none', '内置第三方表（intellij markdown）', [cand('自研 Markdown 解析', 'self-built', '按使用面实现子集')], ['OHPM 无该 Markdown 解析库等价包'], APACHE, 'Markdown 解析需自研', ['把 markdown 解析改为自研子集']) },
  { match: 'com.github', classification: cls('manual', '内置第三方表（GitHub 未收录）', [], ['GitHub 第三方库未收录，无法确定性判定'], { name: 'unknown', risk: 'unknown' }, '需人工确认替换路径', ['确认该库能力与许可证；无等价则标 none/blocked']) },
];

function classifyThirdParty(form: string): KnowledgeClassification | null {
  let best: { match: string; classification: KnowledgeClassification } | null = null;
  for (const rule of THIRD_PARTY_RULES) {
    if ((form === rule.match || form.startsWith(rule.match + ':') || form.startsWith(rule.match + '.') || form.startsWith(rule.match + '-')) && (best === null || rule.match.length > best.match.length)) best = rule;
  }
  return best === null ? null : best.classification;
}

function classifyByKnowledge(id: string): KnowledgeClassification | null {
  const form = id.replace(/^import:/, '');
  const group = form.split(':')[0];
  if (group === 'androidx' || group.startsWith('androidx.')) return classifyAndroidx(group);
  if (group === 'android' || group.startsWith('android.')) return classifyPlatform(group);
  if (group === 'com.android.support' || group.startsWith('com.android.support.')) {
    return cls('none', '内置平台表（support）', [cand('删除/改 ArkUI', 'none', '旧 support 库')], ['Android support 库无 HarmonyOS 对应'], { name: 'Apache-2.0', risk: 'low' }, '旧库引用需清理', ['删除 support 依赖与 import；功能缺失处按 ArkUI 重写']);
  }
  return classifyThirdParty(form);
}

interface GradleDependency {
  coordinate: string;
  group: string;
  artifact: string;
  version: string | null;
  file: string;
  line: number;
  kind: 'direct' | 'alias' | 'bundle';
}

interface ImportUse {
  depId: string;
  file: string;
  line: number;
  simpleName: string;
}

interface WorkItem {
  id: string;
  group: string;
  artifact: string;
  status: Status;
  label: string;
  /** 确定性归类依据（内置映射表/AndroidX/平台/第三方/未收录），供人工审计 */
  classifiedBy: string;
  versions: string[];
  candidates: Candidate[];
  evidence: string[];
  license: { name: string; risk: LicenseRisk };
  risk: string;
  /** manual 拆分：agentAction = 最小待办；blocked = 无法转（需先决策） */
  agentAction: string[];
  blocked: boolean;
  blockedReason: string | null;
  /** 人工核对表（rules/ohpm-verified.json）命中记录：只有它能依据 CPF 把状态提到 auto */
  verified: { by: string; at: string; pkg: string } | null;
  usage: {
    files: number;
    importLines: number;
    usageLines: number;
    sampleFiles: string[];
    sites: Array<{ file: string; line: number }>;
  };
  gradleRefs: Array<{ file: string; line: number; coordinate: string }>;
  importRefs: Array<{ file: string; line: number }>;
}

/* ---------------------------------------------------------------- 参数与工具 */

interface Args {
  root: string;
  out: string;
  json: boolean;
  md: boolean;
  help: boolean;
}

const VALUE_OPTS = new Set(['root', 'out']);
const BOOL_OPTS = new Set(['json', 'md', 'help']);

function fail(message: string, code: number): never {
  console.error('dependency-advisor: ' + message);
  process.exit(code);
}

function parseArgs(argv: string[]): Args {
  const args: Args = { root: '.', out: DEFAULT_OUT, json: false, md: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '-h' || token === '--help') { args.help = true; continue; }
    if (!token.startsWith('--')) fail('无法识别的参数：' + token, 2);
    const eq = token.indexOf('=');
    const key = eq > 2 ? token.slice(2, eq) : token.slice(2);
    const inline = eq > 2 ? token.slice(eq + 1) : null;
    if (BOOL_OPTS.has(key)) {
      if (inline !== null) fail('参数 --' + key + ' 是开关，不能带取值', 2);
      if (key === 'json') args.json = true;
      else if (key === 'md') args.md = true;
      else args.help = true;
      continue;
    }
    if (!VALUE_OPTS.has(key)) fail('未知参数：--' + key, 2);
    let value: string;
    if (inline !== null) {
      value = inline;
    } else {
      const next = argv[i + 1];
      if (next === undefined || next === '' || next.startsWith('--')) fail('参数 --' + key + ' 缺少取值', 2);
      value = next;
      i++;
    }
    if (key === 'root') args.root = value;
    else args.out = value;
  }
  if (args.json && args.md) fail('--json 与 --md 不能同时使用（stdout 只能给一种格式）', 2);
  return args;
}

const SKIP_DIRS = new Set(['build', '.git', '.gradle', '.idea', 'node_modules', 'out', '.refs', '.dsh-ops', 'dist', 'target', '.cxx', '.hvigor']);

function walkFiles(root: string, accept: (name: string) => boolean): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(path);
        continue;
      }
      if (entry.isFile() && accept(entry.name)) out.push(path);
    }
  };
  walk(root);
  out.sort();
  return out;
}

function relOf(root: string, path: string): string {
  return relative(root, path).split(sep).join('/');
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/* ---------------------------------------------------------------- Gradle / version catalog 解析 */

const GRADLE_CONFIGS = [
  'implementation', 'api', 'compileOnly', 'runtimeOnly', 'kapt', 'ksp', 'classpath',
  'testImplementation', 'androidTestImplementation', 'debugImplementation', 'releaseImplementation',
  'coreLibraryDesugaring',
];

interface LibEntry {
  coordinate: string;
  version: string | null;
}

interface VersionCatalog {
  libraries: Map<string, LibEntry>;
  bundles: Map<string, string[]>;
}

function accessorOf(key: string): string {
  return 'libs.' + key.replace(/-/g, '.');
}

function parseVersions(text: string): Map<string, string> {
  const versions = new Map<string, string>();
  let section = '';
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const heading = /^\[([^\]]+)\]$/.exec(line);
    if (heading !== null) { section = heading[1].trim(); continue; }
    if (section !== 'versions') continue;
    const match = /^([A-Za-z0-9_.-]+)\s*=\s*["']([^"']+)["']/.exec(line);
    if (match !== null) versions.set(match[1], match[2]);
  }
  return versions;
}

function parseVersionCatalog(text: string): VersionCatalog {
  const versions = parseVersions(text);
  const libraries = new Map<string, LibEntry>();
  const bundles = new Map<string, string[]>();
  let section = '';
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const heading = /^\[([^\]]+)\]$/.exec(line);
    if (heading !== null) { section = heading[1].trim(); continue; }
    if (section === 'libraries') {
      const match = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/.exec(line);
      if (match === null) continue;
      const key = match[1];
      const value = match[2].trim();
      const simple = /^["']([^"']+)["']$/.exec(value);
      if (simple !== null) {
        libraries.set(accessorOf(key), splitCoordinate(simple[1]));
        continue;
      }
      const moduleMatch = /module\s*=\s*["']([^"']+)["']/.exec(value);
      if (moduleMatch !== null) {
        const versionRef = /version(?:\.ref)?\s*=\s*["']([^"']+)["']/.exec(value);
        const parts = moduleMatch[1].split(':');
        libraries.set(accessorOf(key), {
          coordinate: parts.length >= 2 ? parts[0] + ':' + parts[1] : moduleMatch[1],
          version: versionRef === null ? null : (versions.get(versionRef[1]) ?? versionRef[1]),
        });
        continue;
      }
      const groupMatch = /group\s*=\s*["']([^"']+)["']/.exec(value);
      const nameMatch = /name\s*=\s*["']([^"']+)["']/.exec(value);
      if (groupMatch !== null && nameMatch !== null) {
        const versionRef = /version(?:\.ref)?\s*=\s*["']([^"']+)["']/.exec(value);
        libraries.set(accessorOf(key), {
          coordinate: groupMatch[1] + ':' + nameMatch[1],
          version: versionRef === null ? null : (versions.get(versionRef[1]) ?? versionRef[1]),
        });
      }
      continue;
    }
    if (section === 'bundles') {
      const match = /^([A-Za-z0-9_.-]+)\s*=\s*\[(.*)\]$/.exec(line);
      if (match === null) continue;
      const names = match[2].split(',').map((item) => item.trim().replace(/^["']|["']$/g, '')).filter((item) => item !== '');
      bundles.set('libs.bundles.' + match[1].replace(/-/g, '.'), names);
    }
  }
  return { libraries, bundles };
}

function splitCoordinate(value: string): LibEntry {
  const parts = value.split(':');
  if (parts.length >= 3) return { coordinate: parts[0] + ':' + parts[1], version: parts.slice(2).join(':') };
  if (parts.length === 2) return { coordinate: parts[0] + ':' + parts[1], version: null };
  return { coordinate: value, version: null };
}

function parseGradleFile(rel: string, text: string, catalog: VersionCatalog): GradleDependency[] {
  const deps: GradleDependency[] = [];
  const configs = GRADLE_CONFIGS.join('|');
  const direct = new RegExp('\\b(?:' + configs + ')\\s*[\\(\\s]\\s*[\'"]([^\'"]+)[\'"]', 'g');
  let match = direct.exec(text);
  while (match !== null) {
    const parsed = splitCoordinate(match[1]);
    if (parsed.coordinate.includes(':')) {
      deps.push({ ...parsed, group: parsed.coordinate.split(':')[0], artifact: parsed.coordinate.split(':')[1], file: rel, line: lineOfText(text, match.index), kind: 'direct' });
    }
    match = direct.exec(text);
  }
  const alias = /\blibs\.([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*)/g;
  match = alias.exec(text);
  while (match !== null) {
    const accessor = 'libs.' + match[1];
    const lineStart = text.lastIndexOf('\n', match.index) + 1;
    const lineEnd = text.indexOf('\n', match.index);
    const lineText = text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd);
    if (match[1].startsWith('plugins.') || match[1].startsWith('versions.')) { match = alias.exec(text); continue; }
    if (!new RegExp('\\b(?:' + configs + ')\\b').test(lineText)) { match = alias.exec(text); continue; }
    const line = lineOfText(text, match.index);
    const lib = catalog.libraries.get(accessor);
    if (lib !== undefined) {
      deps.push({ coordinate: lib.coordinate, group: lib.coordinate.split(':')[0], artifact: lib.coordinate.split(':')[1], version: lib.version, file: rel, line, kind: 'alias' });
    } else {
      const bundle = catalog.bundles.get(accessor);
      if (bundle !== undefined) {
        for (const name of bundle) {
          const item = catalog.libraries.get('libs.' + name.replace(/-/g, '.'));
          if (item === undefined) continue;
          deps.push({ coordinate: item.coordinate, group: item.coordinate.split(':')[0], artifact: item.coordinate.split(':')[1], version: item.version, file: rel, line, kind: 'bundle' });
        }
      } else {
        deps.push({ coordinate: 'unresolved:' + accessor, group: 'unresolved', artifact: accessor, version: null, file: rel, line, kind: 'alias' });
      }
    }
    match = alias.exec(text);
  }
  return deps;
}

function lineOfText(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/* ---------------------------------------------------------------- 目录匹配与源码 import 扫描 */

function matchCatalog(form: string, isImport: boolean): CatalogEntry | null {
  const lower = form.toLowerCase();
  const group = lower.split(':')[0];
  let best: CatalogEntry | null = null;
  let bestLen = -1;
  for (const entry of CATALOG) {
    const prefixes: string[] = [];
    if (isImport) {
      prefixes.push(...entry.imports);
    } else {
      if (entry.groupPrefix !== undefined) prefixes.push(entry.groupPrefix);
      if (entry.id.includes(':')) prefixes.push(entry.id);
      if (entry.aliases !== undefined) prefixes.push(...entry.aliases);
    }
    for (const prefix of prefixes) {
      const p = prefix.toLowerCase();
      const hit = isImport
        ? lower === p || lower.startsWith(p + '.')
        : p.includes(':')
          ? lower === p || lower.startsWith(p + ':')
          : group === p || group.startsWith(p + '.');
      if (hit && p.length > bestLen) { best = entry; bestLen = p.length; }
    }
  }
  return best;
}

interface SourceImport {
  dep: CatalogEntry | null;
  prefix: string;
  file: string;
  line: number;
  simpleName: string;
}

const JDK_PREFIXES = ['java.', 'javax.', 'dalvik.', 'jdk.', 'sun.', 'com.sun.', 'org.xml.sax', 'org.w3c.dom', 'org.ietf'];

function isJdkImport(fqn: string): boolean {
  for (const prefix of JDK_PREFIXES) {
    const bare = prefix.endsWith('.') ? prefix.slice(0, -1) : prefix;
    if (fqn === bare || fqn.startsWith(prefix)) return true;
  }
  return false;
}

function unknownImportPrefix(segments: string[]): string {
  if (segments[0] === 'android') return segments.length >= 3 ? 'android.' + segments[1] : 'android';
  if (segments[0] === 'androidx') return segments.length >= 3 ? 'androidx.' + segments[1] : 'androidx';
  if (segments.length >= 4) return segments.slice(0, 3).join('.');
  return segments.slice(0, Math.max(1, segments.length - 1)).join('.');
}

function isOwnImport(fqn: string, ownPackages: string[]): boolean {
  for (const pkg of ownPackages) {
    if (fqn === pkg || fqn.startsWith(pkg + '.')) return true;
  }
  return false;
}

/**
 * 桩/替身源码目录：用来复制第三方包的 package 名以便编译，不代表项目自身包。
 * 覆盖 stubs / stub / _shared-stubs / xxx-stubs 这类命名（legado 嵌套副本会新增变体）。
 */
function isStubSourcePath(rel: string): boolean {
  return rel.split('/').some((segment) => /(^|[-_])stubs?$/.test(segment.toLowerCase()));
}

function scanImports(root: string, files: string[]): { imports: SourceImport[]; filesScanned: number; ownPackages: number } {
  const texts = new Map<string, string[]>();
  const ownPackages = new Set<string>();
  for (const path of files) {
    const text = readText(path);
    if (text === null) continue;
    const lines = text.split('\n');
    texts.set(path, lines);
    const stub = isStubSourcePath(relOf(root, path));
    for (const line of lines) {
      const match = /^\s*package\s+([A-Za-z_][\w.]*)\s*;?/.exec(line);
      // 桩文件里的 package 声明是「冒充第三方包」，不能当成项目自身包，
      // 否则真实第三方 import（如 com.google.gson.*）会被 isOwnImport 整片丢掉。
      if (match !== null && !stub) ownPackages.add(match[1]);
    }
  }
  const own = Array.from(ownPackages).sort();
  const imports: SourceImport[] = [];
  for (const path of files) {
    const lines = texts.get(path);
    if (lines === undefined) continue;
    const rel = relOf(root, path);
    for (let i = 0; i < lines.length; i++) {
      const match = /^\s*import\s+(?:static\s+)?([A-Za-z_][\w.]*)\s*;?/.exec(lines[i]);
      if (match === null) continue;
      const fqn = match[1];
      const segments = fqn.split('.');
      if (isJdkImport(fqn)) continue;
      if (isOwnImport(fqn, own)) continue;
      const simpleName = segments[segments.length - 1];
      const entry = matchCatalog(fqn, true);
      const prefix = entry !== null ? (entry.imports[0] ?? segments.slice(0, 2).join('.')) : unknownImportPrefix(segments);
      imports.push({ dep: entry, prefix, file: rel, line: i + 1, simpleName });
    }
  }
  return { imports, filesScanned: files.length, ownPackages: own.length };
}

/* ---------------------------------------------------------------- 等价映射与工作单组装 */

const BT = String.fromCharCode(96);

interface EquivalenceRow {
  android: string;
  harmony: string;
  kind: string;
  automation: string;
  note: string;
  source: string;
  deprecated: boolean;
}

const EQUIVALENCE_KINDS: string[] = ['symbol', 'method', 'architecture', 'none'];
const EQUIVALENCE_AUTOMATIONS: string[] = ['measured', 'inferred', 'manual-only'];

interface Worklist {
  schema: number;
  tool: string;
  offline: boolean;
  ai: boolean;
  root: string;
  /** 规则/数据层面的可诊断告警（非致命，不影响退出码）：空数组表示无。 */
  warnings: string[];
  /** CPF 表（rules/cpf-libraries.json）状态：missing 表示已显式降级为纯启发式 */
  cpfTable: 'loaded' | 'missing';
  /** CPF 表元信息；missing 时为 null */
  cpf: { entries: number; matchable: number; ageDays: number | null; stale: boolean } | null;
  summary: {
    gradleFiles: number;
    versionCatalogs: number;
    sourceFiles: number;
    dependencies: number;
    usageLines: number;
    byStatus: Record<Status, number>;
    blocked: number;
  };
  dependencies: WorkItem[];
}

/* ---------------------------------------------------------------- CPF 表（rules/cpf-libraries.json） */

interface CpfLib {
  pkg: string;
  upstreamName: string | null;
  lang: string;
  category: string;
  desc: string;
  repoUrl: string;
  ohpm: OhpmInfo | null;
}

interface CpfTable {
  status: 'loaded' | 'missing';
  entries: CpfLib[];
  /** 只有 CPF 的 arkts（ohpm 可安装）条目参与匹配；C/C++ 条目不是 ohpm 包 */
  byName: Map<string, CpfLib>;
  generatedAt: string | null;
  ageDays: number | null;
  stale: boolean;
}

interface CpfMatch {
  lib: CpfLib;
  reason: string;
}

interface VerifiedEntry {
  dependency: string;
  pkg: string;
  verifiedBy: string;
  verifiedAt: string;
  note: string;
}

const CPF_STALE_DAYS = 90;
const GENERIC_SEGMENTS = new Set(['com', 'org', 'net', 'edu', 'gov']);

/**
 * 人工核对过的别名（保守匹配的一部分）：Java 坐标片段 → CPF 包名。
 * 只登记「CPF 条目确实是该上游的移植版」的等价关系；宁缺毋滥，未登记一律不匹配。
 */
const CPF_ALIASES: Array<{ tokens: string[]; pkgs: string[]; reason: string }> = [
  {
    tokens: ['okhttp', 'okhttp3'],
    pkgs: ['@ohos/httpclient'],
    reason: 'OkHttp 的 OpenHarmony 移植版（自述以 OKHTTP 为基础），非 drop-in',
  },
];

/** 名字规范化：小写、去 @ohos/ 作用域、非字母数字折叠成 '-'。 */
function normalizeName(value: string): string {
  return value.toLowerCase().replace(/^@ohos\//, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/**
 * 依赖 id → 保守匹配 token：组名各段 + artifact + 去尾数字变体（okhttp3→okhttp、retrofit2→retrofit）。
 * 只用名字匹配，绝不用 CPF 的 desc 文本做模糊匹配。
 */
function dependencyTokens(id: string): string[] {
  const raw = id.startsWith('import:') ? id.slice(7) : id;
  const split = raw.indexOf(':');
  const group = split < 0 ? raw : raw.slice(0, split);
  const artifact = split < 0 ? '' : raw.slice(split + 1);
  const tokens = new Set<string>();
  for (const segment of group.split('.')) {
    const token = normalizeName(segment);
    if (token.length >= 3 && !GENERIC_SEGMENTS.has(token)) tokens.add(token);
  }
  for (const value of [artifact, raw]) {
    const token = normalizeName(value);
    if (token.length >= 3 && !GENERIC_SEGMENTS.has(token)) tokens.add(token);
  }
  for (const token of Array.from(tokens)) {
    const stripped = token.replace(/\d+$/, '');
    if (stripped !== token && stripped.length >= 4) tokens.add(stripped);
  }
  return Array.from(tokens).sort();
}

function cpfPath(): string {
  return join(codeRoot(), 'rules', 'cpf-libraries.json');
}

function verifiedPath(): string {
  return join(codeRoot(), 'rules', 'ohpm-verified.json');
}

function normalizeOhpm(value: unknown): OhpmInfo | null {
  if (value === null || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const text = (key: string): string | null => (typeof record[key] === 'string' && (record[key] as string).trim() !== '' ? (record[key] as string) : null);
  return { version: text('version'), publishedAt: text('publishedAt'), license: text('license') };
}

function missingCpfTable(): CpfTable {
  return { status: 'missing', entries: [], byName: new Map(), generatedAt: null, ageDays: null, stale: false };
}

/** 读 CPF 表；缺失/损坏都不静默：写 warnings 并返回 missing（调用方据此降级为纯启发式）。 */
function loadCpfTable(warnings: string[]): CpfTable {
  const path = cpfPath();
  if (!existsSync(path)) {
    warnings.push('cpf-table-missing：rules/cpf-libraries.json 不存在，已降级为纯启发式（未读 CPF 清单）');
    return missingCpfTable();
  }
  let parsed: { schema?: unknown; generatedAt?: unknown; libs?: unknown };
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8')) as { schema?: unknown; generatedAt?: unknown; libs?: unknown };
  } catch (error) {
    warnings.push('cpf-table-invalid：rules/cpf-libraries.json 解析失败（' + (error instanceof Error ? error.message : String(error)) + '），已降级为纯启发式');
    return missingCpfTable();
  }
  const rawLibs = Array.isArray(parsed.libs) ? parsed.libs : [];
  const entries: CpfLib[] = [];
  let skipped = 0;
  for (const raw of rawLibs) {
    if (raw === null || typeof raw !== 'object') { skipped++; continue; }
    const record = raw as Record<string, unknown>;
    if (typeof record.pkg !== 'string' || typeof record.repoUrl !== 'string' || typeof record.category !== 'string') { skipped++; continue; }
    entries.push({
      pkg: record.pkg,
      upstreamName: typeof record.upstreamName === 'string' ? record.upstreamName : null,
      lang: typeof record.lang === 'string' ? record.lang : 'unknown',
      category: record.category,
      desc: typeof record.desc === 'string' ? record.desc : '',
      repoUrl: record.repoUrl,
      ohpm: normalizeOhpm(record.ohpm),
    });
  }
  if (skipped > 0) warnings.push('cpf-table-invalid-entry：' + skipped + ' 条 CPF 条目字段不全，已跳过');
  const byName = new Map<string, CpfLib>();
  for (const entry of entries) {
    if (entry.lang !== 'arkts') continue;
    const name = normalizeName(entry.pkg);
    if (name === '' || byName.has(name)) continue;
    byName.set(name, entry);
  }
  const generatedAt = typeof parsed.generatedAt === 'string' && !Number.isNaN(Date.parse(parsed.generatedAt)) ? parsed.generatedAt : null;
  const ageDays = generatedAt === null ? null : Math.max(0, Math.floor((Date.now() - Date.parse(generatedAt)) / 86400000));
  const stale = ageDays !== null && ageDays > CPF_STALE_DAYS;
  if (stale) warnings.push('cpf-table-stale：rules/cpf-libraries.json 生成于 ' + generatedAt + '（' + ageDays + ' 天前，阈值 ' + CPF_STALE_DAYS + ' 天），结论可能过期，建议重新生成');
  return { status: 'loaded', entries, byName, generatedAt, ageDays, stale };
}

/** 保守匹配：名字相等 / 连字符边界前缀 / 人工核对别名；匹配不上就返回空数组（宁缺毋滥）。 */
function matchCpf(table: CpfTable, id: string): CpfMatch[] {
  if (table.status !== 'loaded') return [];
  const tokens = dependencyTokens(id);
  const tokenSet = new Set(tokens);
  const matches: CpfMatch[] = [];
  const seen = new Set<string>();
  const add = (lib: CpfLib, reason: string): void => {
    if (seen.has(lib.pkg)) return;
    seen.add(lib.pkg);
    matches.push({ lib, reason });
  };
  for (const alias of CPF_ALIASES) {
    if (!alias.tokens.some((token) => tokenSet.has(token))) continue;
    for (const pkg of alias.pkgs) {
      const lib = table.byName.get(normalizeName(pkg));
      if (lib !== undefined) add(lib, alias.reason);
    }
  }
  for (const [name, lib] of table.byName) {
    for (const token of tokens) {
      if (name === token || name.startsWith(token + '-') || token.startsWith(name + '-')) {
        add(lib, '同名移植版（非 drop-in，需按使用点核对 API）');
        break;
      }
    }
  }
  return matches;
}

/** 读人工核对表；缺失=空表（不算错误），条目字段不全=告警跳过。 */
function loadVerified(warnings: string[]): VerifiedEntry[] {
  const path = verifiedPath();
  if (!existsSync(path)) return [];
  let parsed: { entries?: unknown };
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8')) as { entries?: unknown };
  } catch (error) {
    warnings.push('ohpm-verified-invalid：rules/ohpm-verified.json 解析失败（' + (error instanceof Error ? error.message : String(error)) + '），按无记录处理');
    return [];
  }
  const rawEntries = Array.isArray(parsed.entries) ? parsed.entries : [];
  const entries: VerifiedEntry[] = [];
  for (const raw of rawEntries) {
    if (raw === null || typeof raw !== 'object') continue;
    const record = raw as Record<string, unknown>;
    if (typeof record.dependency !== 'string' || typeof record.pkg !== 'string' ||
        typeof record.verifiedBy !== 'string' || typeof record.verifiedAt !== 'string') {
      warnings.push('ohpm-verified-invalid-entry：缺少 dependency/pkg/verifiedBy/verifiedAt，已跳过');
      continue;
    }
    entries.push({
      dependency: record.dependency,
      pkg: record.pkg,
      verifiedBy: record.verifiedBy,
      verifiedAt: record.verifiedAt,
      note: typeof record.note === 'string' ? record.note : '',
    });
  }
  return entries;
}

/** 剔除与新证据矛盾的陈旧结论（例如「OHPM 无 X 等价包」）：CPF 已经给出移植版时不能再这么写。 */
function dropStaleEquivalentClaims(item: WorkItem): void {
  item.evidence = item.evidence.filter((line) => !/OHPM 无 .*等价包/.test(line));
}

function cpfCandidate(lib: CpfLib, reason: string): Candidate {
  return {
    name: lib.pkg,
    kind: 'ohpm-cpf',
    note: reason,
    pkg: lib.pkg,
    repoUrl: lib.repoUrl,
    ohpm: lib.ohpm,
    reason,
  };
}

/**
 * 把 CPF 表接进一个工作项：
 * 1) 人工核对表命中 → 允许提升 auto（记录 verifiedBy/verifiedAt）；
 * 2) 否则只做保守匹配 → 加 ohpm-cpf 候选；只有启发式判为 none 的才升 partial，绝不自动升 auto。
 */
function applyCpf(item: WorkItem, table: CpfTable, verified: VerifiedEntry[], warnings: string[]): void {
  for (const entry of verified) {
    if (entry.dependency !== item.id && entry.dependency !== item.group) continue;
    const lib = table.status === 'loaded' ? table.byName.get(normalizeName(entry.pkg)) : undefined;
    if (lib === undefined) {
      warnings.push('ohpm-verified-unmatched：' + entry.dependency + ' → ' + entry.pkg + ' 在 CPF 表里找不到同名条目，记录已忽略');
      continue;
    }
    dropStaleEquivalentClaims(item);
    item.status = 'auto';
    item.label = STATUS_LABEL.auto;
    item.classifiedBy = 'CPF 人工核对表（rules/ohpm-verified.json）';
    item.verified = { by: entry.verifiedBy, at: entry.verifiedAt, pkg: lib.pkg };
    item.candidates.unshift(cpfCandidate(lib, entry.note === '' ? '人工核对过的移植版映射' : entry.note));
    item.evidence.push('rules/ohpm-verified.json：' + entry.dependency + ' → ' + lib.pkg +
      '（verifiedBy ' + entry.verifiedBy + '，' + entry.verifiedAt + '），可机械替换');
    return;
  }
  const matches = matchCpf(table, item.id);
  if (matches.length === 0) return;
  dropStaleEquivalentClaims(item);
  for (const match of matches) {
    const candidate = cpfCandidate(match.lib, match.reason);
    if (!item.candidates.some((existing) => existing.name === candidate.name)) item.candidates.push(candidate);
    item.evidence.push('CPF 表命中 ' + match.lib.pkg + '：' + match.reason + '；仓库 ' + match.lib.repoUrl);
  }
  if (item.status === 'none') {
    item.status = 'partial';
    item.label = STATUS_LABEL.partial;
    item.classifiedBy += '；CPF 表命中移植版（非 drop-in）';
  }
}

function loadEquivalence(warnings: string[]): EquivalenceRow[] {
  try {
    const path = join(codeRoot(), 'rules', 'android-equivalence.json');
    if (!existsSync(path)) return [];
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as {
      mappings?: Array<Record<string, unknown>>;
      manualRules?: Array<Record<string, unknown>>;
    };
    const rows: EquivalenceRow[] = [];
    const manualKeys = new Set<string>();
    // manualRules 是「无自动映射」的权威登记：即使 mappings 漏写，也按人工处理。
    for (const rule of parsed.manualRules ?? []) {
      if (typeof rule.android !== 'string') continue;
      const android = rule.android;
      manualKeys.add(android);
      rows.push({
        android,
        harmony: '',
        kind: 'none',
        automation: 'manual-only',
        note: typeof rule.reason === 'string' ? rule.reason : (typeof rule.note === 'string' ? rule.note : ''),
        source: typeof rule.source === 'string' ? rule.source : 'api-mapping.md',
        deprecated: false,
      });
    }
    for (const mapping of parsed.mappings ?? []) {
      if (typeof mapping.android !== 'string' || typeof mapping.harmony !== 'string') continue;
      if (manualKeys.has(mapping.android)) continue;
      // 与 transcribe-pack 对齐：非法 kind 仍按 symbol 兜底（不抛），但必须留一条可诊断告警。
      const kind = typeof mapping.kind === 'string' && EQUIVALENCE_KINDS.includes(mapping.kind) ? mapping.kind : null;
      if (kind === null) {
        warnings.push('android-mapping-kind-invalid：' + mapping.android + ' kind=' +
          (mapping.kind === undefined ? '<缺失>' : JSON.stringify(mapping.kind)) +
          '，按 symbol 兜底（无法识别的 kind 不参与分流）');
      }
      rows.push({
        android: mapping.android,
        harmony: mapping.harmony,
        kind: kind === null ? 'symbol' : kind,
        automation: typeof mapping.automation === 'string' && EQUIVALENCE_AUTOMATIONS.includes(mapping.automation)
          ? mapping.automation
          : (mapping.confidence === 'measured' ? 'measured' : 'inferred'),
        note: typeof mapping.note === 'string' ? mapping.note : '',
        source: typeof mapping.source === 'string' ? mapping.source : 'api-mapping.md',
        deprecated: mapping.deprecated === true,
      });
    }
    return rows;
  } catch {
    return [];
  }
}

function splitId(id: string): { group: string; artifact: string } {
  if (id.startsWith('import:')) return { group: id.slice(7), artifact: '*' };
  const index = id.indexOf(':');
  if (index < 0) return { group: id, artifact: '*' };
  return { group: id.slice(0, index), artifact: id.slice(index + 1) };
}

function emptyUsage(): WorkItem['usage'] {
  return { files: 0, importLines: 0, usageLines: 0, sampleFiles: [], sites: [] };
}

function buildClassifiedWork(id: string): WorkItem {
  const parts = splitId(id);
  const knowledge = classifyByKnowledge(id);
  const status: Status = knowledge === null ? 'manual' : knowledge.status;
  return {
    id,
    group: parts.group,
    artifact: parts.artifact,
    status,
    label: STATUS_LABEL[status],
    classifiedBy: knowledge === null ? '未收录（无确定性归类）' : knowledge.by,
    versions: [],
    candidates: knowledge === null ? [] : knowledge.candidates.map((candidate) => ({ ...candidate })),
    evidence: knowledge === null
      ? [id.startsWith('import:') ? '源码 import 未收录（离线映射无此依赖）' : 'Gradle 坐标未收录（离线映射无此依赖）']
      : knowledge.evidence.slice(),
    license: knowledge === null ? { name: 'unknown', risk: 'unknown' } : { ...knowledge.license },
    risk: knowledge === null ? '无法从离线映射判定替换路径；需人工评估是否可转' : knowledge.risk,
    agentAction: knowledge === null
      ? ['确认该依赖能否用系统 API/自研替代；无等价则改判 none 并排除出机械替换']
      : knowledge.actions.slice(),
    blocked: false,
    blockedReason: null,
    verified: null,
    usage: emptyUsage(),
    gradleRefs: [],
    importRefs: [],
  };
}

function ensureWork(items: Map<string, WorkItem>, id: string, entry: CatalogEntry | null): WorkItem {
  const existing = items.get(id);
  if (existing !== undefined) return existing;
  const item: WorkItem = entry !== null
    ? {
        id: entry.id,
        group: splitId(entry.id).group,
        artifact: splitId(entry.id).artifact,
        status: entry.status,
        label: STATUS_LABEL[entry.status],
        classifiedBy: '内置映射表',
        versions: [],
        candidates: entry.candidates.map((candidate) => ({ ...candidate })),
        evidence: entry.evidence.slice(),
        license: { ...entry.license },
        risk: entry.risk,
        agentAction: entry.manualAction === undefined ? [] : entry.manualAction.slice(),
        blocked: entry.blocked === true,
        blockedReason: entry.blockedReason ?? null,
        verified: null,
        usage: emptyUsage(),
        gradleRefs: [],
        importRefs: [],
      }
    : buildClassifiedWork(id);
  items.set(id, item);
  return item;
}

function resolveCatalogForGradle(dep: GradleDependency): CatalogEntry | null {
  if (dep.coordinate.startsWith('unresolved:')) return null;
  return matchCatalog(dep.coordinate, false);
}

function resolveCatalogForImport(prefix: string): CatalogEntry | null {
  return matchCatalog(prefix, true);
}

function addEquivalenceEvidence(item: WorkItem, entry: CatalogEntry | null, rows: EquivalenceRow[]): void {
  if (entry === null || entry.equivalenceKeywords === undefined) return;
  for (const row of rows) {
    const hit = entry.equivalenceKeywords.some((keyword) => row.android === keyword || row.android.includes(keyword));
    if (!hit) continue;
    const base = 'rules/android-equivalence.json：' + row.android;
    const suffix = row.note === '' ? '' : '（' + row.note + '）';
    let text: string;
    if (row.kind === 'none' || row.automation === 'manual-only') {
      // 不能表述成可用映射：明确写「无自动映射 / 必须人工迁移」。
      const why = row.kind === 'none' ? 'kind=none' : 'automation=manual-only';
      text = base + ' 无可用自动映射（' + why + '），必须人工迁移' + suffix;
    } else if (row.automation === 'measured') {
      text = base + ' → ' + row.harmony + '（measured：实测验证）' + suffix;
    } else {
      text = base + ' → ' + row.harmony + '（inferred：推断，未经实测，落地前需实测验证）' + suffix;
    }
    if (row.deprecated) text += '（deprecated：该映射已废弃，需复核）';
    if (!item.evidence.includes(text)) item.evidence.push(text);
  }
}

function buildWorklist(rootAbs: string, rootDisplay: string): Worklist {
  const gradlePaths = walkFiles(rootAbs, (name) => name === 'build.gradle' || name === 'build.gradle.kts');
  const tomlPaths = walkFiles(rootAbs, (name) => name === 'libs.versions.toml');
  const sourcePaths = walkFiles(rootAbs, (name) => name.endsWith('.kt') || name.endsWith('.java'));
  const catalog: VersionCatalog = { libraries: new Map(), bundles: new Map() };
  for (const toml of tomlPaths) {
    const text = readText(toml);
    if (text === null) continue;
    const parsed = parseVersionCatalog(text);
    for (const [key, value] of parsed.libraries) catalog.libraries.set(key, value);
    for (const [key, value] of parsed.bundles) catalog.bundles.set(key, value);
  }
  const gradleDeps: GradleDependency[] = [];
  for (const path of gradlePaths) {
    const text = readText(path);
    if (text === null) continue;
    gradleDeps.push(...parseGradleFile(relOf(rootAbs, path), text, catalog));
  }
  const imports = scanImports(rootAbs, sourcePaths).imports;
  const warnings: string[] = [];
  const equivalence = loadEquivalence(warnings);
  const cpf = loadCpfTable(warnings);
  const verified = loadVerified(warnings);
  const items = new Map<string, WorkItem>();

  for (const dep of gradleDeps) {
    const entry = resolveCatalogForGradle(dep);
    const id = entry !== null ? entry.id : dep.coordinate;
    const item = ensureWork(items, id, entry);
    if (dep.version !== null && !item.versions.includes(dep.version)) item.versions.push(dep.version);
    item.gradleRefs.push({ file: dep.file, line: dep.line, coordinate: dep.coordinate });
    if (dep.coordinate.startsWith('unresolved:')) {
      item.blocked = true;
      item.blockedReason = 'Gradle version catalog alias 未解析（libs.versions.toml 缺少该 alias）';
      item.evidence.push('Gradle 引用了未解析的 alias：' + dep.coordinate);
    }
  }

  const importNames = new Map<string, Map<string, Set<string>>>();
  for (const imp of imports) {
    const entry = imp.dep ?? resolveCatalogForImport(imp.prefix);
    const id = entry !== null ? entry.id : 'import:' + imp.prefix;
    const item = ensureWork(items, id, entry);
    if (entry === null && item.evidence.length === 1) {
      if (imp.prefix.startsWith('android.')) {
        item.evidence = ['Android 平台 API（不是 Gradle 依赖），走源码级 API 映射'];
        item.agentAction = ['按 rules/android-equivalence.json / adapters 做源码级 API 映射，不按包机械替换'];
        item.risk = '平台 API 需逐类映射；无 OHPM 包可换';
      } else if (imp.prefix.startsWith('androidx.')) {
        item.agentAction = ['检索 OHPM/ArkTS 是否有该 AndroidX 库替代；无等价则改判 none 并人工重写'];
        item.risk = 'AndroidX 未收录库：先确认替代路径，再决定 none/manual';
      } else {
        item.agentAction = ['确认 import 来源：项目内部包/平台 API/第三方库；第三方库检索 OHPM 后登记结论（无等价→none）'];
      }
    }
    item.importRefs.push({ file: imp.file, line: imp.line });
    item.usage.importLines++;
    let byFile = importNames.get(id);
    if (byFile === undefined) { byFile = new Map(); importNames.set(id, byFile); }
    let names = byFile.get(imp.file);
    if (names === undefined) { names = new Set(); byFile.set(imp.file, names); }
    names.add(imp.simpleName);
  }

  const fileLines = new Map<string, string[]>();
  const linesOf = (file: string): string[] => {
    let lines = fileLines.get(file);
    if (lines !== undefined) return lines;
    const text = readText(join(rootAbs, file));
    lines = text === null ? [] : text.split('\n');
    fileLines.set(file, lines);
    return lines;
  };
  for (const [id, byFile] of importNames) {
    const item = items.get(id);
    if (item === undefined) continue;
    const files: string[] = [];
    for (const [file, names] of byFile) {
      files.push(file);
      const lines = linesOf(file);
      const patterns = Array.from(names).sort().map((name) => new RegExp('\\b' + name.replace(/[.*+?^\${}()|[\]\\]/g, '\\$&') + '\\b'));
      for (let i = 0; i < lines.length; i++) {
        if (/^\s*import\s/.test(lines[i])) continue;
        let hit = false;
        for (const pattern of patterns) if (pattern.test(lines[i])) { hit = true; break; }
        if (!hit) continue;
        item.usage.usageLines++;
        if (item.usage.sites.length < 20) item.usage.sites.push({ file, line: i + 1 });
      }
    }
    item.usage.files = files.length;
    item.usage.sampleFiles = files.sort().slice(0, 5);
  }

  const list = Array.from(items.values());
  for (const item of list) {
    const direct = matchCatalog(item.id, false);
    const entry = direct !== null ? direct : matchCatalog(item.id.replace(/^import:/, ''), true);
    if (entry !== null) addEquivalenceEvidence(item, entry, equivalence);
    applyCpf(item, cpf, verified, warnings);
    item.gradleRefs.sort((a, b) => (a.file !== b.file ? (a.file < b.file ? -1 : 1) : a.line - b.line));
    item.importRefs.sort((a, b) => (a.file !== b.file ? (a.file < b.file ? -1 : 1) : a.line - b.line));
    item.usage.sites.sort((a, b) => (a.file !== b.file ? (a.file < b.file ? -1 : 1) : a.line - b.line));
    item.versions.sort();
  }
  list.sort((a, b) => {
    const sa = STATUS_ORDER.indexOf(a.status);
    const sb = STATUS_ORDER.indexOf(b.status);
    if (sa !== sb) return sa - sb;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const byStatus: Record<Status, number> = { auto: 0, partial: 0, manual: 0, none: 0 };
  let usageLines = 0;
  let blocked = 0;
  for (const item of list) {
    byStatus[item.status]++;
    usageLines += item.usage.usageLines;
    if (item.blocked) blocked++;
    if (item.agentAction.length === 0) {
      const usage = '（' + item.usage.files + ' 文件 / ' + item.usage.importLines + ' import 行 / ' + item.usage.usageLines + ' 使用行）';
      if (item.status === 'auto') item.agentAction.push('删除该依赖与初始化调用，确认转写后代码不再引用' + usage);
      else if (item.status === 'partial') item.agentAction.push('按使用点逐处替换为 Harmony 候选（先 import 后调用点）' + usage);
      else if (item.status === 'none') item.agentAction.push('无 OHPM 等价：按使用点重写，不能包级替换' + usage);
      else item.agentAction.push('人工评估替换路径；无等价则改判 none' + usage);
    }
  }
  return {
    schema: SCHEMA_VERSION,
    tool: TOOL,
    offline: true,
    ai: false,
    root: rootDisplay,
    warnings,
    cpfTable: cpf.status,
    cpf: cpf.status === 'loaded'
      ? { entries: cpf.entries.length, matchable: cpf.byName.size, ageDays: cpf.ageDays, stale: cpf.stale }
      : null,
    summary: {
      gradleFiles: gradlePaths.length,
      versionCatalogs: tomlPaths.length,
      sourceFiles: sourcePaths.length,
      dependencies: list.length,
      usageLines,
      byStatus,
      blocked,
    },
    dependencies: list,
  };
}

/* ---------------------------------------------------------------- 输出 */

function candidateText(candidate: Candidate): string {
  return BT + candidate.name + BT + '（' + candidate.kind + '）' + (candidate.note === '' ? '' : '：' + candidate.note);
}

function renderMarkdown(worklist: Worklist): string {
  const lines: string[] = [];
  lines.push('# 依赖/API 替换工作单');
  lines.push('');
  lines.push('> 由 ' + BT + 'dependency-advisor' + BT + ' 离线生成（纯确定性、零 AI、不联网）。status 语义：**auto** 可机械替换 / **partial** 部分可替换 / **manual** 需手写 / **none** 无等价（OHPM 与 CPF 表均无 drop-in）。');
  lines.push('> manual 已拆成 ' + BT + 'agentAction' + BT + '（最小待办）与 ' + BT + 'blocked' + BT + '（无法转，需先决策）；每项都带使用点/行数，供 agent 批量处理。');
  lines.push('> CPF 命中只给 ' + BT + 'ohpm-cpf' + BT + ' 候选（有移植版、非 drop-in，status 最多 partial）；只有 ' + BT + 'rules/ohpm-verified.json' + BT + ' 人工核对过的映射才允许 auto。');
  if (worklist.cpfTable === 'missing') {
    lines.push('> CPF 表：' + BT + 'rules/cpf-libraries.json' + BT + ' 缺失 → 已降级为纯启发式（未读 667 条清单）。');
  } else if (worklist.cpf !== null) {
    lines.push('> CPF 表：' + BT + 'rules/cpf-libraries.json' + BT + ' 已加载 ' + worklist.cpf.entries + ' 条（可匹配 ' + worklist.cpf.matchable + ' 条 ohpm 包）' +
      (worklist.cpf.ageDays === null ? '，生成时间未知' : '，生成于 ' + worklist.cpf.ageDays + ' 天前'));
    if (worklist.cpf.stale) lines.push('> ⚠️ CPF 表已超过 ' + CPF_STALE_DAYS + ' 天未更新（stale）：候选可能过期，建议重新生成，不阻断本次输出。');
  }
  lines.push('');
  lines.push('## 汇总');
  lines.push('');
  lines.push('| 指标 | 值 |');
  lines.push('|---|---|');
  lines.push('| 扫描根 | ' + BT + worklist.root + BT + ' |');
  lines.push('| Gradle 文件 | ' + worklist.summary.gradleFiles + ' |');
  lines.push('| version catalog | ' + worklist.summary.versionCatalogs + ' |');
  lines.push('| 源码文件 | ' + worklist.summary.sourceFiles + ' |');
  lines.push('| 依赖数 | ' + worklist.summary.dependencies + ' |');
  lines.push('| auto / partial / manual / none | ' + worklist.summary.byStatus.auto + ' / ' + worklist.summary.byStatus.partial + ' / ' + worklist.summary.byStatus.manual + ' / ' + worklist.summary.byStatus.none + ' |');
  lines.push('| blocked（manual 中无法转） | ' + worklist.summary.blocked + ' |');
  lines.push('| 使用行合计 | ' + worklist.summary.usageLines + ' |');
  lines.push('');
  if (worklist.warnings.length > 0) {
    lines.push('## 诊断告警（非致命）');
    lines.push('');
    for (const warning of worklist.warnings) lines.push('- ' + warning);
    lines.push('');
  }
  for (const status of STATUS_ORDER) {
    const group = worklist.dependencies.filter((item) => item.status === status);
    if (group.length === 0) continue;
    lines.push('## ' + STATUS_LABEL[status] + '（' + status + '）');
    lines.push('');
    for (const item of group) {
      lines.push('### ' + BT + item.id + BT + (item.versions.length > 0 ? '  ' + item.versions.join(', ') : ''));
      lines.push('');
      lines.push('- 使用面：' + item.usage.files + ' 文件 / ' + item.usage.importLines + ' import 行 / ' + item.usage.usageLines + ' 使用行');
      if (item.usage.sites.length > 0) {
        const sites = item.usage.sites.slice(0, 8).map((site) => BT + site.file + ':' + site.line + BT).join('、');
        lines.push('- 使用点（前 8）：' + sites);
      }
      if (item.candidates.length > 0) lines.push('- Harmony 候选：' + item.candidates.map(candidateText).join('；'));
      if (item.evidence.length > 0) lines.push('- 证据：' + item.evidence.join('；'));
      lines.push('- 许可证：' + item.license.name + '（风险 ' + item.license.risk + '）');
      if (item.risk !== '') lines.push('- 迁移风险：' + item.risk);
      if (status === 'manual') {
        lines.push('- agentAction（最小待办）：');
        for (const action of item.agentAction) lines.push('  - ' + action);
        lines.push('- blocked：' + (item.blocked ? '是' : '否') + (item.blockedReason === null ? '' : '（' + item.blockedReason + '）'));
      }
      if (item.gradleRefs.length > 0) {
        const refs = item.gradleRefs.slice(0, 3).map((ref) => BT + ref.file + ':' + ref.line + BT).join('、');
        lines.push('- Gradle 声明：' + refs);
      }
      lines.push('');
    }
  }
  const legal = worklist.dependencies.filter((item) => item.license.risk === 'high' || item.license.risk === 'unknown');
  if (legal.length > 0) {
    lines.push('## 需法务/许可证确认（license risk）');
    lines.push('');
    for (const item of legal) {
      lines.push('- ' + BT + item.id + BT + '：' + item.license.name + '（' + item.license.risk + '）' + (item.blocked ? '，且 blocked' : ''));
    }
    lines.push('');
  }
  return lines.join('\n') + '\n';
}

function renderHuman(worklist: Worklist): string {
  const lines: string[] = [];
  lines.push('依赖/API 替换工作单：' + worklist.root);
  lines.push('Gradle ' + worklist.summary.gradleFiles + ' · 源码 ' + worklist.summary.sourceFiles + ' · 依赖 ' + worklist.summary.dependencies +
    '（auto ' + worklist.summary.byStatus.auto + ' / partial ' + worklist.summary.byStatus.partial +
    ' / manual ' + worklist.summary.byStatus.manual + ' / none ' + worklist.summary.byStatus.none + '，blocked ' + worklist.summary.blocked + '）');
  lines.push('CPF 表：' + (worklist.cpfTable === 'missing'
    ? '缺失（已降级为纯启发式）'
    : worklist.cpf === null ? '未知' : worklist.cpf.entries + ' 条（可匹配 ' + worklist.cpf.matchable + ' 条）' +
      (worklist.cpf.stale ? '，已 stale ' + worklist.cpf.ageDays + ' 天' : '')));
  const shown = worklist.dependencies.slice(0, 30);
  for (const item of shown) {
    const usage = item.usage.files + 'f/' + item.usage.importLines + 'i/' + item.usage.usageLines + 'u';
    lines.push('  [' + item.status + '] ' + item.id + (item.blocked ? ' (blocked)' : '') + '  ' + usage +
      (item.candidates.length > 0 ? '  → ' + item.candidates[0].name : ''));
  }
  if (worklist.dependencies.length > shown.length) lines.push('  … 其余 ' + (worklist.dependencies.length - shown.length) + ' 项见工作单文件');
  if (worklist.warnings.length > 0) lines.push('告警：' + worklist.warnings.length + ' 条（详见工作单 JSON 的 warnings 字段）');
  lines.push('输出：见 --out 目录（dependency-worklist.json / dependency-worklist.md）');
  return lines.join('\n') + '\n';
}

const USAGE = [
  'dependency-advisor —— Android 依赖/API 替换 advisor（离线、纯确定性、零 AI）',
  '',
  '用法：apk2hap dependency-advisor --root <android 工程> [--out <dir>] [--json|--md] [--help]',
  '  源码树：node cli/dependency-advisor.ts …（参数同上）',
  '',
  '  --root <dir>   要扫描的 Android 工程根目录（build.gradle/.kts、gradle/libs.versions.toml、.kt/.java）',
  '  --out <dir>    输出目录，默认 out/dependency-advisor；写 dependency-worklist.json 与 .md',
  '  --json         stdout 只输出 JSON（工作单仍写入 --out）',
  '  --md           stdout 只输出 Markdown（工作单仍写入 --out）',
  '  --help         显示本帮助，exit 0',
  '',
  'status：auto=可机械替换，partial=部分可替换，manual=需手写（拆 agentAction/blocked），none=无等价（OHPM 与 CPF 表均无 drop-in）。',
  '映射来源：内置离线表 + rules/android-equivalence.json + rules/cpf-libraries.json（CPF 表：命中只给 ohpm-cpf 候选并升 partial）；不联网、不编造；源码只读。',
  '人工核对：rules/ohpm-verified.json（带 verifiedBy/verifiedAt 的记录才允许把状态提到 auto）。',
  '确定性：依赖/证据/使用点排序，无时间戳/随机数；同一输入两次运行输出逐字节相同。',
  '退出码：0 成功；1 扫描/写入失败；2 用法错误。',
].join('\n');

function main(argv: string[]): void {
  const args = parseArgs(argv);
  if (args.help) { process.stdout.write(USAGE + '\n'); return; }
  const rootAbs = resolve(args.root);
  let isDir = false;
  try {
    isDir = statSync(rootAbs).isDirectory();
  } catch {
    fail('root 不存在：' + args.root, 2);
  }
  if (!isDir) fail('root 不是目录：' + args.root, 2);
  const worklist = buildWorklist(rootAbs, args.root);
  const outDir = resolve(args.out);
  mkdirSync(outDir, { recursive: true });
  const jsonText = JSON.stringify(worklist, null, 2) + '\n';
  const mdText = renderMarkdown(worklist);
  writeFileSync(join(outDir, 'dependency-worklist.json'), jsonText, 'utf8');
  writeFileSync(join(outDir, 'dependency-worklist.md'), mdText, 'utf8');
  if (args.json) process.stdout.write(jsonText);
  else if (args.md) process.stdout.write(mdText);
  else process.stdout.write(renderHuman(worklist));
}

try {
  main(process.argv.slice(2));
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error('dependency-advisor: ' + message);
  process.exit(1);
}
