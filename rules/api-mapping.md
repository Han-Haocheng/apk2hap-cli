# Android → ArkTS API 映射

[文档索引](../docs/README.md) · [English](api-mapping.en.md)

本文件是 `rules/android-equivalence.json` 的唯一真源；JSON 是生成物（schema 2，含 `sourceSha256`），
改完本文件后用 `node cli/arkts-query.ts --build|--refresh` 重新生成，手改 JSON 会被覆盖。

- 一行一条；表格列固定为 `Android | HarmonyOS | kind | automation | note`。
- `HarmonyOS` 列只写纯净符号、kit 路径或架构级目标表达式，**禁止中文散文**；说明文字一律写进 `note`（解析器遇到中文散文直接报错）。
- `kind` 按 **Android 侧形态** 判定，不看目标侧：`symbol`（可导入符号，按 import 路径/simpleName 参与 import 级匹配）/ `method`（调用形态：含 `(` 的条目只在调用点命中，不参与 import 级匹配）/ `architecture`（需架构级替换）/ `none`（无对应）。
  - 例：`android.content.SharedPreferences` 的 Android 侧是类名 → `symbol`；标成 `method` 会让它丢掉 import 路径级命中。`java.nio.charset.Charset.forName("GBK")` 的 Android 侧是调用形态 → `method`。
- 类引用一律写**全限定名**（`android.*` / `androidx.*` / `java.*` / 三方包名）；注解保留 `@Xxx` 用法形态（写成限定名会让 import 级匹配误命中注解类）。查询侧 exact > prefix > 子串，输入裸类名仍能命中。
- 注解保留 `@Xxx` 形态是**刻意为之**：不匹配 import，避免把需要人工 DDL 设计的文件误标为已映射（假自动化）。
- `automation` 枚举：`measured`（实测验证）/ `inferred`（推断，未经实测）/ `manual-only`（只能人工）。
- `measured` 表示「符号存在」且「语义与形态均已核对」；仅搜到符号不足以标 measured，语义存疑一律标 `inferred`。
- `note` 以 `DEPRECATED:` 开头表示该映射已废弃：解析器置 `deprecated=true` 并去掉该前缀（不新增列）。
- 生成器写出的表不产生 `match` 字段；`match`（`exact` | `regex`）仅供人工临时手写映射时使用，不构成稳定契约。
- `kind=none` 的条目写在「无对应（manual）」节：该节每行同时生成 mapping（`kind=none`、`automation=manual-only`、harmony 记为 `—`）与 `manualRules` 记录。
- `note` 以 `可移除：` 开头的条目，表示该注解 import 可被自动删除（C1 import-annotation）；未以此为前缀且 `automation=manual-only` / `kind=none` 的条目，其 import 槽保留为人工点。
- `kind=none` 的条目必须位于「无对应（manual）」节，因此其 `automation` 固定为 `manual-only`；这类条目的功能语义（如注解 import 可自动删除）由 `note` 的 `可移除：` 前缀表达，不由 `automation` 字段表达。

## 数据

覆盖分四块：AndroidX 六大架构组件（Room / Lifecycle / Navigation / WorkManager / Paging / Preference）、`android.*` 高频类、图形与文件 IO、三方网络与序列化。

| Android | HarmonyOS | kind | automation | note |
|---|---|---|---|---|
| `androidx.room.RoomDatabase` | `relationalStore.RdbStore` | symbol | measured | 用 executeSql/querySql 的 Promise 版最省事 |
| `androidx.room.Room` | `relationalStore.getRdbStore` | architecture | inferred | Room.databaseBuilder 换成 getRdbStore(context, StoreConfig)；库名/加密/安全级别都在 StoreConfig |
| `androidx.room.RoomDatabase.Builder` | `relationalStore.StoreConfig` | architecture | inferred | Builder 的 fallbackToDestructiveMigration/addMigrations 无等价开关，升级策略要手写 |
| `@Entity 字段` | `CREATE TABLE DDL` | architecture | inferred | Room 实体可脚本转 SQL，字段类型/索引仍需人工核对 |
| `@PrimaryKey` | `CREATE TABLE DDL` | architecture | inferred | 建表 SQL 写 ID INTEGER PRIMARY KEY AUTOINCREMENT，经 executeSql 执行 |
| `@Index` | `CREATE INDEX DDL` | architecture | inferred | 索引改手写 SQL；普通表 CREATE INDEX 语法未逐字确认 |
| `@Insert` | `relationalStore.RdbStore.insert` | architecture | inferred | 注解生成的插入方法改 insert(table, values, conflict?) 命令式调用 |
| `@Update` | `relationalStore.RdbStore.update` | architecture | inferred | 改 update(values, predicates)，SQL 与参数需手写 |
| `@Delete` | `relationalStore.RdbStore.delete` | architecture | inferred | 改 delete(predicates)，条件表达式需手写 |
| `androidx.room.OnConflictStrategy` | `relationalStore.ConflictResolution` | symbol | inferred | 仅名称可对应，数值不对应（Room REPLACE=1 vs ON_CONFLICT_REPLACE=5），按语义重选 |
| `androidx.room.Migration` | `relationalStore.RdbStore.version` | architecture | inferred | 无 Migration 链；升级靠读 rdbStore.version 后手写 DDL 并回写版本 |
| `android.app.Activity` 的 View 体系入口 `android.view.View` | `ui-arkui-patterns` | architecture | manual-only | View 体系无 1:1 对应，随页面整体替换处理；方向见 rules/ui-arkui-patterns.md |
| `android.view.ViewGroup` | `ui-arkui-patterns` | architecture | manual-only | 容器语义并入 ArkUI 布局容器，随页面整体替换；不保留自定义 ViewGroup |
| `android.util.AttributeSet` | `ui-arkui-patterns` | architecture | manual-only | 自定义属性体系消失，属性改 ArkTS 字段或 @Prop，随页面重写 |
| `androidx.appcompat.app.AppCompatActivity` | `ui-arkui-patterns` | architecture | manual-only | Activity 体系整体替换为 UIAbility + 页面结构，见 rules/ui-arkui-patterns.md |
| `androidx.core.net.toUri()` | `uri.URI` | method | inferred | ArkTS 无 String 扩展函数：x.toUri() 改写为 new uri.URI(x)；参数校验需自写 |
| `androidx.lifecycle.Lifecycle` | `UIAbility` | architecture | manual-only | 无页面级 Lifecycle 抽象；页面级用 aboutToAppear/aboutToDisappear，进程级用 UIAbility 阶段方法 |
| `android.text.TextUtils` | `String` | symbol | inferred | isEmpty/isBlank 改写为 length===0 / trim().length===0；join/ellipsize/split 需自写，语义不完全等价 |
| `androidx.lifecycle.ViewModel` | `AppStorageV2` | architecture | inferred | 状态容器：跨页状态用 AppStorageV2、实例内状态用 @ObservedV2/@Trace；不做 1:1 假设，需逐页核对 |
| `androidx.lifecycle.AndroidViewModel` | `AppStorageV2 + common.UIAbilityContext` | architecture | inferred | 构造注入的 Application 换成 UIAbilityContext，其余同 ViewModel |
| `androidx.lifecycle.LiveData` | `ObservedV2 + Trace` | architecture | inferred | 可观察数据换 @ObservedV2 类的 @Trace 字段；observe/removeObserver 改 @Monitor 或手动回调 |
| `androidx.lifecycle.MutableLiveData` | `ObservedV2 + Trace` | architecture | inferred | setValue/postValue 改成直接赋值 @Trace 字段；跨线程更新需回主线程 |
| `androidx.lifecycle.LifecycleObserver` | `UIAbility.onCreate + onWindowStageCreate` | architecture | inferred | 生命周期回调改 UIAbility 阶段方法；页面级用 aboutToAppear/aboutToDisappear |
| `androidx.lifecycle.LifecycleOwner` | `UIAbility` | architecture | inferred | 页面即组件，无独立 LifecycleOwner 抽象；需要时用 UIContext 判活 |
| `androidx.navigation.NavController` | `NavPathStack` | architecture | inferred | push/pop 对应 pushPath/pop；参数经 NavPathInfo 传，返回结果用 onPop 回调 |
| `androidx.navigation.NavHostController` | `NavPathStack` | architecture | inferred | 同上；NavHost 的图定义改 Navigation + NavDestination 路由表 |
| `androidx.navigation.compose.NavHost` | `Navigation + NavDestination` | architecture | inferred | 每条 composable 路由改 NavDestination；深层链接需另配 |
| `androidx.navigation.NavGraphBuilder` | `Navigation + NavDestination` | architecture | inferred | 路由表在 Navigation 内声明，无 builder DSL |
| `androidx.navigation.NavBackStackEntry` | `NavPathStack.getAllPathName` | method | inferred | 取栈顶/全栈名用 getAllPathName/getParamByName，无 Entry 对象 |
| `androidx.work.WorkManager` | `backgroundTaskManager` | architecture | inferred | 无常驻调度器；短时任务用 backgroundTaskManager 申请，周期任务无等价 |
| `androidx.work.OneTimeWorkRequest` | `backgroundTaskManager` | architecture | inferred | 延时/约束参数需人工换算，不是同一调度模型 |
| `androidx.paging.PagingSource` | `IDataSource` | architecture | inferred | 分页协议手写：IDataSource 的 totalCount/getData 与 load(params) 语义不同 |
| `androidx.paging.Pager` | `IDataSource` | architecture | inferred | 配置项（pageSize/initialKey）要落到 IDataSource 实现里 |
| `androidx.paging.PagingData` | `LazyForEach` | architecture | inferred | 数据流换成 LazyForEach + 数据源，差分刷新需手动 notifyDataReloaded |
| `androidx.preference.PreferenceManager` | `preferences` | architecture | inferred | 键值存储改 preferences；默认值/类型转换手写 |
| `androidx.preference.PreferenceDataStore` | `preferences` | architecture | inferred | get/put 系列改 preferences.get/put/flush |
| `androidx.core.content.ContextCompat.checkSelfPermission` | `abilityAccessCtrl.checkAccessToken(tokenID, permissionName)` | method | inferred | 返回 Promise<GrantStatus>；tokenID 需经 bundleManager.getBundleInfoForSelf 取得 |
| `androidx.core.app.ActivityCompat.requestPermissions` | `abilityAccessCtrl.requestPermissionsFromUser(context, permissionList)` | method | inferred | 返回 Promise<PermissionRequestResult>；权限须先在 module.json5 声明 |
| `androidx.activity.result.contract.ActivityResultContracts` | `picker` | architecture | inferred | 无 ActivityResult 契约机制；选文件直接调 DocumentViewPicker（1:N，import 级替换不足，需人工拆分） |
| `androidx.activity.compose.rememberLauncherForActivityResult` | `picker` | architecture | inferred | Compose 无等价 launcher，改为直接 await picker 接口并处理返回数组 |
| `android.app.Activity` | `UIAbility` | symbol | measured | 还需 windowStage.loadContent 与生命周期改造 |
| `android.app.Service` | `UIAbility` | architecture | inferred | 无常驻 Service；短时任务用 backgroundTaskManager，长时后台受限需申请，不能直译 |
| `android.app.Application` | `UIAbility + AppStorageV2` | architecture | inferred | 全局初始化放 UIAbility.onCreate；跨页共享状态放 AppStorageV2 |
| `android.app.Notification` | `notificationManager.publish` | architecture | inferred | 通知对象换 NotificationRequest，渠道/模板需重建 |
| `android.app.NotificationManager` | `notificationManager` | symbol | measured | cancel/cancelAll 同名；发布前需 requestEnableNotification 授权 |
| `android.app.NotificationChannel` | `notificationManager.addNotificationSlot` | method | inferred | 渠道概念对应 Slot，重要性枚举取值需逐项映射 |
| `android.content.Intent` | `Navigation + NavPathStack` | architecture | measured | router 已废弃；跨应用跳转用 startAbility + want |
| `android.content.Context` | `common.UIAbilityContext` | architecture | inferred | 页面内用 getContext()/getHostContext()；filesDir/cacheDir 由它提供 |
| `android.content.SharedPreferences` | `preferences.Preferences` | symbol | measured | 经 getPreferences(context, name) 获取实例，实例上做 get/put/flush |
| `android.content.BroadcastReceiver` | `common.EventHub` | architecture | inferred | 仅进程内事件；系统广播多数不可用，需系统权限与能力 |
| `android.content.pm.PackageManager` | `bundleManager` | symbol | measured | getBundleInfoForSelf/getBundleInfo 取版本与包信息 |
| `android.database.Cursor` | `relationalStore.ResultSet` | symbol | measured | query 返回 ResultSet；goToNextRow/getString/getLong，用完 close |
| `android.database.sqlite.SQLiteDatabase` | `relationalStore.RdbStore` | symbol | measured | 建表/批插走 executeSql/batchInsert；事务用 beginTransaction/commit/rollBack |
| `android.database.sqlite.SQLiteOpenHelper` | `relationalStore.RdbStore` | architecture | inferred | onCreate/onUpgrade 回调改为启动时读 version 后手写 DDL |
| `android.os.Handler` | `setTimeout` | architecture | inferred | postDelayed 对应 setTimeout；跨线程投递语义不同，需回主线程 |
| `android.os.Build` | `deviceInfo` | symbol | measured | osFullName/sdkApiVersion 等字段替代 Build.VERSION |
| `android.os.Environment` | `Environment` | symbol | inferred | @kit.CoreFileKit；getUserDownloadDir 等仅部分设备可用；无外部存储与 mkdirs，路径改 context.filesDir/cacheDir |
| `android.media.MediaStore` | `photoAccessHelper` | architecture | inferred | 无媒体库 SQL 查询；改 photoAccessHelper 的 picker/接口，权限模型不同 |
| `android.net.Uri` | `uri.URI` | architecture | inferred | uri.URI 按 RFC3986 解析并提供 scheme/path；picker 返回 string URI，fileUri 做互转 |
| `android.util.Base64` | `util.Base64Helper` | symbol | inferred | encodeToString/decodeSync；NO_WRAP/URL_SAFE 无对应参数，按 Type 人工选型 |
| `android.widget.Toast` | `promptAction` | symbol | measured | promptAction.showToast({message, duration})；无跨进程队列 |
| `android.util.Log` | `hilog` | symbol | measured | hilog.info/warn/error/debug 按级别对应 d/i/w/e；domain 与 tag 需按规范分配，不接受任意字符串拼接 |
| `android.graphics.Bitmap` | `image.PixelMap` | symbol | inferred | 像素数据接口；用完调 release() |
| `android.graphics.BitmapFactory` | `image.createImageSource` | symbol | inferred | decodeFile/decodeStream 改 createImageSource(src).createPixelMap(opts) |
| `android.graphics.Canvas` | `drawing.Canvas` | symbol | measured | 离屏 new drawing.Canvas(pixelmap)；界面绘制走 CanvasRenderingContext2D |
| `android.graphics.Paint` | `drawing.Pen` | symbol | inferred | 描边用 Pen、填充用 Brush，需按用途拆分 |
| `android.graphics.Matrix` | `drawing.Matrix` | symbol | measured | pre/post 系列方法同名；与 Canvas 组合顺序需核对 |
| `android.graphics.Color` | `common2D.Color` | symbol | inferred | 结构体 {alpha,red,green,blue}；无 parseColor/argb 静态方法；不接受字符串 |
| `android.graphics.Rect` | `common2D.Rect` | symbol | measured | {left,top,right,bottom}，单位 px |
| `android.graphics.RectF` | `common2D.Rect` | symbol | measured | 浮点矩形，同一类型 |
| `android.graphics.Typeface` | `drawing.Typeface` | symbol | inferred | 经 drawing.Font.setTypeface(typeface) 生效 |
| `android.graphics.drawable.Drawable` | `DrawableDescriptor` | symbol | inferred | 仅资源型描述符，非可绘制基类；动态 Drawable 需改 PixelMap |
| `java.io.File` | `fileIo` | symbol | inferred | 无路径类型：路径改 string，操作走 fileIo.* 模块函数；fileIo.File 是 open 后的句柄 |
| `java.io.InputStream` | `fileIo.readSync(fd, buffer)` | method | inferred | openSync 得 fd 后读入 ArrayBuffer |
| `java.io.FileOutputStream` | `fileIo.writeSync(fd, buffer)` | method | inferred | 用 fileIo.OpenMode 打开后写入 fd |
| `java.util.zip.ZipInputStream` | `zlib.decompressFile` | symbol | inferred | 只能整包解压落盘，不能流式逐 entry 读取 |
| `org.xmlpull.v1.XmlPullParser` | `xml.XmlPullParser` | symbol | measured | 来自 @kit.ArkTS；见 pitfalls |
| `java.nio.charset.Charset.forName("GBK")` | `util.TextDecoder.create` | method | inferred | 入参是 Uint8Array，编码名以参数传入（如 'gbk'） |
| `okhttp3.OkHttpClient` | `rcp.createSession` | architecture | measured | 客户端实例改 RCP 会话；单次请求可用 http.createHttp |
| `okhttp3.Request` | `http.HttpRequestOptions` | architecture | measured | 请求对象拆为选项 method/header/readTimeout/extraData |
| `okhttp3.Response` | `http.HttpResponse` | architecture | inferred | 响应取 result/responseCode/header/cookies |
| `okhttp3.Interceptor` | `rcp.Interceptor` | architecture | inferred | 实现 intercept()，经 createSession 的 interceptors 注入 |
| `okhttp3.ConnectionPool` | `rcp.ConnectionConfiguration` | architecture | inferred | 连接池语义在 ConnectionConfiguration，不在 createSession |
| `java.net.HttpURLConnection` | `http.createHttp` | architecture | inferred | createHttp() 是模块级工厂返回请求对象，再调 request(url, options) |
| `com.google.gson.JsonParser` | `JSON.parse` | method | measured | parse(text, reviver?, options?) |
| `com.google.gson.Gson` | `JSON` | architecture | measured | fromJson/toJson 改 JSON.parse/JSON.stringify |
| `android.webkit.WebView` | `webview.WebviewController` | architecture | measured | Web({src, controller}) 组件 + 控制器 |
| `android.webkit.WebSettings` | `Web` | architecture | inferred | 对应 Web 组件属性 javaScriptAccess/domStorageAccess/fileAccess |
| `android.webkit.JavascriptInterface` | `registerJavaScriptProxy` | method | inferred | registerJavaScriptProxy(obj, name, methodList, asyncMethodList)；文档标注该接口已废弃 |
| `androidx.documentfile.provider.DocumentFile` | `fileIo` | architecture | inferred | 对 picker 返回 URI 直接用 fileIo；目录遍历改 fileIo.listFile（入参形态待复核） |
| `androidx.datastore.core.DataStore` | `preferences` | architecture | inferred | DataStore 持久化模型 ↔ preferences；快照类型不可直接对应 |
| `androidx.compose.foundation.lazy.LazyColumn` | `List + LazyForEach + IDataSource` | architecture | measured | 大数据量必须用 LazyForEach |
| `androidx.compose.runtime.State` | `Local + Trace` | architecture | inferred | 可观察状态换 @Local 或 @Trace 字段；订阅粒度需按刷新范围核对 |
| `androidx.compose.runtime.mutableStateOf` | `Local` | architecture | inferred | 组件内可变状态换 @Local；跨组件共享需提升到 @ObservedV2 类 |
| `androidx.compose.runtime.remember` | `Local + aboutToAppear` | architecture | inferred | remember 的存活期对应组件实例；初始化放 aboutToAppear |

## 无对应（manual）

以下条目无直接对应：`kind=none`、`automation=manual-only`，harmony 记为 `—`，原因记在本节，并同步进 `manualRules`。

| Android | 原因 |
|---|---|
| `androidx.lifecycle.viewModelScope` | ArkUI 无内建协程作用域；用 async/Promise，销毁时手动取消 |
| `androidx.lifecycle.lifecycleScope` | 同上；页面级用 aboutToDisappear 清理，无结构化并发作用域 |
| `androidx.lifecycle.ProcessLifecycleOwner` | 无进程级生命周期抽象；前后台监听需在 UIAbility.onForeground/onBackground 自行聚合 |
| `androidx.work.Worker` | 无后台执行框架承载 Worker；只能改短时任务或提醒，无法保证后台长跑 |
| `androidx.work.PeriodicWorkRequest` | 无周期调度等价；可用 reminderAgentManager 近似，但语义与配额不同 |
| `androidx.preference.PreferenceFragmentCompat` | AndroidX Preference 的页面/序列化体系无对应；设置页须手写 ArkUI 页面 + preferences |
| `androidx.room.TypeConverter` | 无类型转换器注册点；字段读写自行转换 |
| `androidx.room.Relation` | 无关系映射注解；JOIN 手写并对齐结果集 |
| `@Dao` | 无注解处理器/DAO 生成；接口方法逐条改写为 RdbStore 调用 |
| `@Query` | 无注解；SQL 字符串直接传 query/querySql，参数绑定人工改写 |
| `@ColumnInfo` | 无列元数据注解；列名对齐需人工，读取用 ResultSet 列索引 |
| `androidx.room.Dao` | 无注解处理器，DAO 接口方法逐条改写为 RdbStore 调用 |
| `androidx.room.Query` | SQL 原样搬运，参数绑定需手改 |
| `androidx.room.Insert` | 插入语义可对应，表名与冲突策略仍需人工确认 |
| `androidx.room.Update` | 改 update(values, predicates)，条件表达式手写 |
| `androidx.room.Delete` | 改 delete(predicates)，条件表达式手写 |
| `androidx.room.Index` | 索引改手写 SQL，唯一索引需人工核对 |
| `androidx.annotation.Keep` | 可移除：纯编译期保留标记，ProGuard 保活语义在 ArkTS 侧无对应，import 可直接删除 |
| `androidx.annotation.StringRes` | 可移除：资源 id 注解在编译期展开，资源改 $r 后该 import 不再需要 |
| `androidx.annotation.ColorInt` | 可移除：颜色类型标注无 ArkTS 对应，值改 ResourceColor 后 import 直接删除 |
| `android.annotation.SuppressLint` | 可移除：Lint 抑制在 ArkTS 无对应，删除 import 即可，检查改由 hvigor 承担 |
| `android.content.IntentFilter` | 无注册式过滤机制；EventHub 只有订阅-发布 |
| `android.content.ContentResolver` | provider 查询/批量操作无等价；仅文件型 URI 可用 fileIo 近似 |
| `android.content.ContentProvider` | 无 ContentProvider 机制，需 picker + 沙箱复制 |
| `android.os.Bundle` | ArkTS 无 Bundle 类型；参数用 interface/Record 或 want.parameters 承载 |
| `android.os.Looper` | 无显式 Looper；主线程模型由 ArkTS 运行时提供 |
| `android.os.HandlerThread` | 无 HandlerThread；耗时任务放 taskpool，线程模型不同 |
| `android.provider.Settings` | 无系统设置读写 API；多数项需系统权限且不开放 |
| `com.google.gson.annotations.SerializedName` | 标准 ArkTS 无注解字段名绑定，字段需手工对齐 |
| `kotlinx.serialization` | 无 @Serializable 编译器插件；TurboTrans 为三方库 |
| `android.provider.DocumentsContract` | 无 SAF 契约/查询 API；picker 直接返回 URI 字符串，无树形查询接口 |
| `com.google.gson.JsonObject` | Gson JsonObject 无对应类；解析结果用 interface/Record 承载，取值需人工改写 |
| `okhttp3.MediaType.toMediaType` | 媒体类型降级为 Content-Type 头字符串，无 MediaType 类型 |
| `okhttp3.RequestBody.toRequestBody` | 请求体内容走 extraData，无 RequestBody 类型 |
| `org.json.JSONObject` | 可变 DOM 无对应；JSON 命名空间只有 parse/stringify/has/remove |
| `Compose Text` | 声明式但布局/测量模型不同，不能自动转 |
