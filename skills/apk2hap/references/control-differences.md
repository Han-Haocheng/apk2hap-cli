# 控制层差异对照（可勾选）

数据层与逻辑层按 1:1 逐文件逐符号对照（见 [layers.md](layers.md)「三层复刻口径」）；本清单只管**控制层**：模型 1:1、控制在逻辑上一致、视图重新设计但位置与功能不变。九类差异逐行看四列，判据是可验收句——一条不满足即登记为偏差，不许按「差不多」放过。

勾选口径：每类四列全部有结论（有对应、有坑、判据可验）才勾；任一行填「无对应」的，按阻塞点上报。

## 1 生命周期
- [ ] 本类已逐条对照

| Android 写法 | ArkUI 对应 | 常见坑 | 可验收判据 |
|---|---|---|---|
| `Activity.onCreate/onStart/onResume/onPause/onStop/onDestroy` | 自定义组件 `aboutToAppear` / `aboutToDisappear`（创建后 build 前、析构前）；页面显示/隐藏用 `onPageShow` / `onPageHide` | 两套不是一一对应：Activity 是窗口级、App 切前后台不销毁页面；ArkUI 页面进出栈才触发 `onPageShow/onPageHide`，而这套页面生命周期承载在 `NavDestination` 上；`onAppear/onDisAppear` 是通用组件事件，别当页面生命周期用 | 同一操作（进页 / 切后台 / 返回 / 退栈）在两端产生的回调序列一致，且每个回调恰好执行一次 |
| `onResume` 里刷新数据 | `onPageShow` 里刷新 | 把刷新写在 `aboutToAppear` 只在首次创建执行，返回页面不触发 | 返回页面后数据刷新一次，且不重复叠加订阅 |
| 主动调用生命周期方法做状态重置 | 生命周期回调是框架私有调用，不能从应用侧主动调用 | 想复用初始化逻辑必须抽成普通方法，两侧各自调用 | App 切后台再回前台不触发 `aboutToAppear/aboutToDisappear`（组件没被销毁） |

## 2 线程模型
- [ ] 本类已逐条对照

| Android 写法 | ArkUI 对应 | 常见坑 | 可验收判据 |
|---|---|---|---|
| `Handler` / `Looper` / `HandlerThread` | 无 Looper；耗时任务放 TaskPool（`@Concurrent` 函数）或 Worker，主线程只做调度与 UI | TaskPool 单任务执行上限 3 分钟（不含 Promise/async 的 I/O 耗时），更长的用 Worker（无上限）；TaskPool 不指定线程、工作线程里不能用 AppStorage | 主线程单次同步 JS <2.6s（`rules/arkts-restrictions.md`：>3s 触发 AppFreeze）；重活全部落在工作线程 |
| `AsyncTask` | TaskPool 提交任务 + 结果回主线程 | 提交/取消/异常的时序与 `onPostExecute` 不同；不能边跑边回写 UI 状态 | 同一任务的提交、取消、异常三条路径在两端的回调顺序一致，且失败不吞异常 |
| 线程间共享可变对象 | 只经可序列化通道（参数/返回值）收发 | 直接共享引用在 TaskPool 里拿不到（线程隔离），Worker 需 `postMessage` | 跨线程数据无引用共享；改一处不影响另一侧已有值 |

## 3 返回栈与导航
- [ ] 本类已逐条对照

| Android 写法 | ArkUI 对应 | 常见坑 | 可验收判据 |
|---|---|---|---|
| `Activity` + `BackStack` | `Navigation` + `NavPathStack` | `router` 已废弃（`rules/api-mapping.md`：measured）；用 `router` 的实现要整体换掉，不是换个 API 名 | 同一路径序列（A→B→C 逐级返回）在两端的栈深度与页面顺序一致 |
| `NavController.navigate/popBackStack` | `NavPathStack.pushPath` / `pop` | 参数经 `NavPathInfo` 传，没有 `BackStackEntry` 对象；返回结果用 `onPop` 回调；取栈名用 `getAllPathName` | 返回结果能从子页传回父页并被消费一次；根页返回键不产生空栈或白屏 |
| `Intent` 跳转 | 应用内用 Navigation；跨应用用 `startAbility` + `want` | 把 `Intent` 的 extras 直接塞进路由参数，丢失类型与校验 | 跨应用跳转的参数集合与失败分支（无目标 Ability）两端一致 |

## 4 权限
- [ ] 本类已逐条对照

| Android 写法 | ArkUI 对应 | 常见坑 | 可验收判据 |
|---|---|---|---|
| `requestPermissions` + `onRequestPermissionsResult` | `abilityAccessCtrl.requestPermissionsFromUser(context, permissionList)`，返回 `Promise<PermissionRequestResult>` | 没有回调，只有 Promise；`grantStatus` 与 `authResults` 要按位读；结果里带是否还能再问（第二次被拒后系统不再弹） | 授权被拒后第二次入口必须仍可触发申请，不得静默失效；永久拒绝要给出可点达的去设置引导 |
| `checkSelfPermission` 前置判断 | `abilityAccessCtrl.checkAccessToken` | 只查不申请，用户改过系统设置后缓存会过期 | 从设置页返回后权限状态重新读取且与系统一致 |
| 允许 / 拒绝两条分支各写一套 UI | 两条分支复用同一状态机 | 拒绝分支常被写成「什么都不做」 | 允许与拒绝两条路径的状态迁移序列与 Android 端逐条一致 |

## 5 持久化
- [ ] 本类已逐条对照（仅接口对应，不构成迁移结论）

| Android 写法 | ArkUI 对应 | 常见坑 | 可验收判据 |
|---|---|---|---|
| `SharedPreferences` | `preferences`：`getPreferences(context, name)` 取实例，再做 `get/put/flush` | `put` 后必须 `flush` 才落盘（`rules/pitfalls.md`）；默认值与类型转换要手写 | 写入序列后读回的键值集合与 Android 端一致；进程重启后数据仍在 |
| `Room` / `SQLiteOpenHelper` | `relationalStore`：`getRdbStore` + `StoreConfig`；`executeSql/querySql`（Promise 版最省事）、`ResultSet`、`ConflictResolution` | 接口对应而已：无 Migration 链（读 `rdbStore.version` 后手写 DDL 再回写）、`OnConflictStrategy` 数值不对应（REPLACE=1 vs ON_CONFLICT_REPLACE=5）、`beginTransaction` 同步而 `createTransaction` 异步不能混用、`ResultSet` 必须 `close` | 同一写入序列后表结构与行集合与 Android 端一致；事务失败后数据回到事务前；无泄漏的 `ResultSet` |
| `DataStore` | `preferences` | 快照类型没有直接对应，别照抄 Flow 型读写 | 同一读写序列两端产生的快照内容一致 |

## 6 状态管理
- [ ] 本类已逐条对照（无对应项已登记）

| Android 写法 | ArkUI 对应 | 常见坑 | 可验收判据 |
|---|---|---|---|
| `@State` 对应物：组件内可变状态 | `@State` / `@Prop` / `@Link` | 作用域不同：`@State` 只在所属组件内生效；父子同步要 `@Prop`（单向）/ `@Link`（双向） | 同一输入下的状态迁移序列（字段→值→时刻）两端一致 |
| `@Observed` 对象 + 观察者 | `@Observed` + `@ObjectLink` | 嵌套对象的深层变更不自动触发；数组整体替换 vs 元素修改语义不同 | 深层字段变更后订阅方各刷新一次，不重复、不漏 |
| `ViewModel` + `LiveData` / `StateFlow` | `AppStorage` / 组件状态（模型层留在逻辑域） | **无直接对应**：LiveData 的生命周期感知订阅、StateFlow 的 conflate 与多订阅者重放、ViewModel 的 savedStateHandle 与作用域销毁时机，都不能照搬；TaskPool 工作线程不能用 AppStorage | 订阅者数量变化不改变最终状态；页面销毁后不得再有状态回写；退出重启后需恢复的字段逐条列出并有归属 |

## 7 后台任务
- [ ] 本类已逐条对照（不支持项已登记为阻塞点）

| Android 写法 | ArkUI 对应 | 常见坑 | 可验收判据 |
|---|---|---|---|
| `Service`（常驻后台） | 无常驻 Service；短时/长时后台用 `backgroundTaskManager` 申请，长时后台受限需申请，不能直译 | 「申请」不等于「调度」；申请要带 `bgMode` 与 `wantAgent`，退后台后仍需续期管理 | 退后台后任务的实际落点（申请/延迟任务/不支持）在报告里写明，不得静默丢任务 |
| `WorkManager`（周期/约束任务） | `workScheduler` 延迟任务 + `WorkSchedulerExtensionAbility` 回调 | 没有 WorkManager 的周期与约束模型等价物；延迟任务由系统调度，不能保证精确时刻 | 同一触发条件下两端的执行次数与顺序一致；不执行时给出可核查原因 |
| `AlarmManager` 定时 | 定时器在后台会被冻结，不能当闹钟用；需要准点就用延迟任务或长时任务 | 把 `setInterval` 当闹钟，锁屏后静默停摆 | 锁屏/退后台后按约定要么仍执行、要么显式记录「不执行」，且与文档口径一致 |

## 8 事件
- [ ] 本类已逐条对照

| Android 写法 | ArkUI 对应 | 常见坑 | 可验收判据 |
|---|---|---|---|
| `LocalBroadcastManager` | `emitter`：命名空间 API（`on/once/off/emit`，全局事件队列、跨线程可用）或 `Emitter` 实例 API（实例间隔离） | 命名空间 API 是**全局**队列，要隔离必须用 Emitter 实例；两者不能混着当同一个东西用 | 同一发布/订阅序列两端的到达次数与顺序一致；退订后不再收到 |
| `BroadcastReceiver`（系统事件） | `commonEventManager`：`createSubscriberSync` 建订阅者，`subscribe` / `publish` | 公共事件有系统事件与权限约束，不等价于进程内广播；粘性事件后来订阅者也能收到 | 系统事件来源、过滤条件与两端的投递次数一致；跨进程场景有权限声明 |
| 事件里携带可变对象 | 只带可序列化数据 | 闭包/Alive 传对象在跨线程时会失效或变形 | 事件载荷结构与字段名两端一致，且接收方拿到的是值不是引用 |

## 9 弹层与提示
- [ ] 本类已逐条对照

| Android 写法 | ArkUI 对应 | 常见坑 | 可验收判据 |
|---|---|---|---|
| `Toast` | `promptAction.showToast`，**必须经 UIContext**（`this.getUIContext().getPromptAction()` 取到 PromptAction 再调用） | 旧的全局 `prompt.showToast` 自 API 9 起不再维护；无 UIContext 的调用在多窗口/多实例下会落错窗口或不可用 | 同一操作触发的提示类型、文案来源与出现次数一致；不得因缺少 UIContext 静默不显示 |
| `AlertDialog` / `Dialog` | `PromptAction.showDialog`（同样经 UIContext） | 弹层有生命周期：没关闭就再次打开会叠加；返回键与点击外部区域的行为要一致 | 弹层可关闭，关闭后状态回到触发前；连点两次不产生两个弹层 |
| `ProgressDialog` | 无等价物：自己搭 `Dialog` + 状态变量 | 把进度弹层写成 Toast，任务结束不消失 | 任务结束（成功/失败/取消）三态都关闭弹层，且不残留遮罩 |

## 依据

- 仓内已测表：`rules/api-mapping.md`（measured/inferred 标记）、`rules/pitfalls.md`、`rules/arkts-restrictions.md`。
- 官方文档核对（2026-12-03 查）：`promptAction` + `UIContext.getPromptAction`（旧 `prompt.showToast` 自 API 9 不再维护）、自定义组件与 `NavDestination` 页面生命周期、`emitter`（命名空间级 vs 实例级）、TaskPool vs Worker（3 分钟上限、不指定线程、不能用 AppStorage）、`backgroundTaskManager`（API 9+ 短时/长时任务）与 `workScheduler` + `WorkSchedulerExtensionAbility`。
- 本清单不含迁移结论：持久化两条只写接口对应；写实现前按 `rules/pitfalls.md` 逐条核对。
