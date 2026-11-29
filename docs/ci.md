# CI 与验证范围

本文对应 issue #11（`[ci] CI 覆盖不到设备/UI 链路：需要 self-hosted runner 方案`）。目标是把
「托管 runner 实际覆盖了什么」写清楚，并给出 self-hosted runner 的接入方案、安全判据与退出码口径。

> **口径约定**：本文只写核实过的命令与 flag——每条都来自 `node cli/<cmd>.ts --help` 实测输出、
> `.github/workflows/ci.yml` 现状或源码定位（给出 `文件:行`）。**未实装**的 workflow 片段会显式
> 标注「未实装，需 Lead 审核后加入」，本文不修改 `ci.yml`。
> 本文不入 npm 包：`package.json` 的 `files` 白名单不含 `docs/`。

---

## 1. 现状：托管 runner 覆盖什么、不覆盖什么

### 1.1 现有两个 job（`.github/workflows/ci.yml`）

| job | runner | 超时 | 做什么 |
|---|---|---|---|
| `test (node 24.x)` / `test (node 26.x)` | `ubuntu-latest` | 25 min | `npm ci` → `node -v && npm -v` → `node --test 'tests/*.test.ts'` |
| `package (install-form contract)` | `ubuntu-latest` | 20 min | `npm pack` → `npm i -g --prefix <tmp>` → `apk2hap --version` 第 2 行非空 → `node scripts/pack-install-check.mjs --no-case` |

触发面：`pull_request`、`push` 到 `main`、`workflow_dispatch`；权限只有 `contents: read`；
`concurrency` 按 ref 取消在跑。分支保护的必需检查是本表第一列那三个名字（`test (node 24.x)`、
`test (node 26.x)`、`package (install-form contract)`），`enforce_admins` 开启、只允许 squash、
禁 force push。

**能覆盖**：纯逻辑与 CLI 契约（参数解析、`--help`、退出码、stdout JSON）、fixtures 驱动的用例、
以及「打包 → 装临时前缀 → 跑一次命令」的安装形态契约。

**不能覆盖**：一切需要设备、DevEco SDK、上游语料仓库的用例。它们不失败，而是 **skip**——
`node --test` 的 skip 不影响退出码，所以整个 job 仍然绿。

### 1.2 实测：全量套件的 11 条 skip

本机（有上游语料工作副本、**没有**真机）实测，2026-11-29：

```bash
node --test 'tests/*.test.ts'
# ℹ tests 1072
# ℹ pass 1061
# ℹ fail 0
# ℹ skipped 11
# ℹ duration_ms 102649
```

**rc = 0**：11 条 skip 一条都没让套件变红。逐条如下（`文件:行` + 实测 reason）：

| # | 定位 | 门控 | 实测 reason（截断） |
|---|---|---|---|
| 1 | `tests/case.test.ts:538` | `LEGADO_STAGE_DEPS`（`.refs/arkts-adapt-baseline` 等，539 行处 `existsSync` 过滤） | 缺少上游证据：`/mnt/d/Project/legado-with-MD3/.refs/arkts-adapt-baseline…` |
| 2 | `tests/transcribe-pack.test.ts:1008` | `/mnt/d/Project/legado-with-MD3/.refs/closure-bookhelp` | SKIP |
| 3 | `tests/cpf-libraries.test.ts:101` | `out/research/tpc/README.md` | 本地快照 `out/research/tpc/README.md` 不存在（`out/` 不入库） |
| 4 | `tests/cpf-libraries.test.ts:106` | 同上 | 同上 |
| 5 | `tests/kotlin-adapters.test.ts:438` | `WAVE2 = <repoRoot>/out/boundary-wave2`（436 行定义） | SKIP |
| 6 | `tests/kotlin-adapters.test.ts:495` | 同上 `WAVE2` | SKIP |
| 7 | `tests/arkts-query.test.ts:910` | `REAL_SDK = /mnt/d/Project/legado-with-MD3/.ohos-sdk/linux/26.0.0`（15 行定义） | SKIP |
| 8 | `tests/lint-cache.test.ts:181` | `ARKTS_LINT_REAL_{PROJECT,SDK,HVIGOR}` 任一为空（182-186 行） | 缺 `ARKTS_LINT_REAL_PROJECT` / `…_SDK` / `…_HVIGOR` |
| 9 | `tests/dependency-advisor.test.ts:838` | `ARKTS_ADVISOR_FULL !== '1'`（798 行定义） | 设置 `ARKTS_ADVISOR_FULL=1` 才扫描真实 legado 树（约 52s） |
| 10 | `tests/device-test.test.ts:434`（`t.skip` 在 440 行） | 找不到 `ARKTS_DEVICE_TEST_HDC` / `$OHOS_BASE_SDK_HOME/26.0.0/toolchains/hdc` | 缺 `ARKTS_DEVICE_TEST_HDC` / `OHOS_BASE_SDK_HOME` |
| 11 | `tests/ui-check.test.ts:566` | `process.env.APK2HAP_DEVICE === undefined` | SKIP |

分类合计：**缺上游 `.refs` 证据 2 条 + 缺 `out/` 已生成产物 4 条 + 缺 SDK 1 条 +
缺 hvigor 工程 1 条 + 缺上游大仓开关 1 条 + 缺设备 2 条 = 11 条**。

### 1.3 换到托管 runner：还要多 5 条

上面 11 条要的 `.refs`、`out/`、SDK、设备，托管 runner 上同样没有——所以它们照样 skip。
**此外**还有 5 条在本机能跑、在 runner 上会变 skip，因为门控是硬编码的绝对路径
`/mnt/d/Project/legado-with-MD3`：

| # | 定位 | 门控 |
|---|---|---|
| 1 | `tests/pack-context.test.ts:710` | `WEB_SRC = …/legado-with-MD3/modules/web/src`（453 行定义） |
| 2 | `tests/extract-closure.test.ts:743` | `WEB_ROOT = …/legado-with-MD3/modules/web`（590 行定义） |
| 3 | `tests/extract-closure.test.ts:963` | 同上 `WEB_ROOT`（js-ts 别名 smoke） |
| 4 | `tests/extract-closure.test.ts:1326` | `LEGADO_SRC = …/legado-with-MD3/app/src/main/java`（987 行定义） |
| 5 | `tests/triage-boundary.test.ts:324` | 同上 `LEGADO_SRC`（18 行定义） |

→ **托管 runner 上预计 16 条 skip（11 + 5）**。注意这是推断：本机实测只到第一组 11 条，
尚无托管 runner 的原始输出；两组用例的差异来自环境，两边都 rc=0。issue #11 正文里的「11 条」
应理解为**本机实测的 11 条**，不是 runner 上的条数。

三个推论：

1. **self-hosted runner 只解决 2 条**（第 10、11 条，设备）。其余 14 条要的是
   `/mnt/d/Project/legado-with-MD3` 这个**开发者本地工作副本**、它下面的 `.refs/` 与 `out/`
   产物，以及若干 `ARKTS_*` 开关；路径是硬编码绝对路径，不随仓库走。想让它们在 CI 跑，要么在
   runner 上准备同一路径的语料副本，要么保持 skip——**不能靠改测试绕**（断言与门控是契约）。
2. **skip 不是失败**。所以「CI 全绿」的严格含义是：已执行的那部分通过；这些门控用例一条都没跑。
3. **没有「模拟器镜像」门控**。issue 正文提到的 `APK2HAP_EMULATOR_IMAGE` 在当前仓库
   **全仓 0 命中**：没有任何用例或代码读它，模拟器镜像绑定在实例上（见 §3.3 的勘误）。

### 1.4 顺带：`package` job 也少跑了一段

`package` job 用的是 `pack-install-check.mjs --no-case`，该 flag 的语义是「跳过一条真实 case 的
`adapt`/`diff` 两阶段」。也就是说安装形态里的**真实两阶段 case** 在 CI 里不执行，只在本地
`node scripts/pack-install-check.mjs` 全量跑时验证。

---

## 2. 风险：「CI 全绿」不等于「设备链路已验证」

### 2.1 绿的语义边界

| 分支保护看的是 | 实际证明的 |
|---|---|
| `test (24.x)` / `test (26.x)` 绿 | 无设备/无 SDK/无上游语料的用例通过 |
| `package` 绿 | pack 后能在临时前缀里 `--version`、`--help`、`--list` 对齐（不含真实 case） |

**没有任何一个必需检查证明**：HAP 能装到设备、`ui-check` 的 fail-closed 内容判据成立、
快照非全黑、`hilog` 无 forbid 命中。也就是 L5「设备证据」与 L6 的设备侧行为验证在 CI 里是
**零覆盖**，且因为 skip 不影响退出码，覆盖率为零这件事在 CI 面板上看不出来。

### 2.2 更隐蔽的一种假绿

`rc` 不能当唯一判据：设备 `force-stop` 之后，设备侧 `uitest dumpLayout` 仍会 `rc=0`，但只有一棵
空树（~420 B）。`ui-check` 因此只看内容（节点数 ≥ 20、截图非全黑），否则整批 `ENV_UNUSABLE`、
`exit 3`。任何把 `ui-check` 包一层 `|| true`、或只看 rc 的 CI 写法，都会把这种「设备活着但界面是空的」
当成通过。

### 2.3 PR 里怎么写清未覆盖项

建议在 PR 描述里固定一段（不是模板强制，但缺了就等于没声明）：

```markdown
## 验证范围
- [ ] 托管 CI 全绿（`test` + `package`）—— 只覆盖非环境门控用例
- [ ] 设备链路：**未覆盖** / 已按 `docs/ci.md` §3 在 self-hosted 上跑过 `device-test`、`ui-check`
- [ ] 本次改动影响的环境门控用例（`ui-check` 真机 smoke / `device-test` 真机 `--check` / 其它 9 条）：逐条写「跳过原因」或「已在何处跑过」
- [ ] 未跑的原因若是「本地没有 `/mnt/d/Project/legado-with-MD3`」，写明是哪几条
```

判定原则：**改了 `src/device/` 或 `cli/device-test.ts` / `cli/ui-check.ts` 的 PR，没有设备证据就不算验证完成**，
不能因为三个必需检查是绿的就合并。

---

## 3. self-hosted runner 接入

### 3.1 标签约定

在 runner 注册侧打标签，workflow 只引用：

```yaml
runs-on: [self-hosted, linux, x64, harmony-device]
```

- `self-hosted` / `Linux` / `X64` 是 GitHub 自动加的默认标签（匹配不区分大小写），不需要手打。
- `harmony-device`：本机接了真机（能 `hdc tconn <ip:port>` 且 `hdc list targets` 可见）。
- 建议再加 `harmony-emulator`：装好 DevEco SDK 的 `Emulator` 与镜像、能跑 `--cold` 的机器。
  真机与模拟器能力分开打标签，避免「有真机的机器」被迫接模拟器冷启动 job。

### 3.2 runner 上必须预装什么

| 项 | 为什么需要 | 怎么自证 |
|---|---|---|
| Node 24+（矩阵 24.x/26.x） | `test` job 的矩阵口径 | `node -v`、`npm -v` |
| `hdc` | `device-test`/`ui-check` 的唯一通道；解析顺序是 `--hdc` > `$HDC` > `$OHOS_BASE_SDK_HOME/26.0.0/toolchains/hdc` > `PATH` | `hdc list targets` |
| DevEco SDK（`$OHOS_BASE_SDK_HOME`） | `<sdk>/26.0.0/{ets,js,native,toolchains,previewer}` 齐全，`doctor` 的 `sdk` 项才 PASS | `node cli/doctor.ts --sdk $OHOS_BASE_SDK_HOME --hvigor $HVIGOR_HOME` |
| `hvigor`（`$HVIGOR_HOME`） | 指向含 `@ohos/hvigor/bin/hvigor.js` 的 node_modules 目录 | 同上，`hvigor` 项 PASS |
| `Emulator` + 已创建实例 + 镜像 | `ui-check --cold` 只调 `Emulator -start`；实例必须**预先创建** | `Emulator -list`；镜像是否已下载看 `Emulator -imageList`（`-downloaded <true/false>` 可选） |
| `NODE_HOME` | 构建子进程按它找 `node`；默认 `/usr/bin` | `doctor` 的 `node-home` 项不再是 SKIP |
| java ≥ 17 与 `kotlinc` | 若要在该 runner 上跑**全量** `test`（`gen-golden` 依赖 `kotlinc`） | `doctor` 的 `jvm-toolchain` 项 |

`doctor` 的检查项是固定的 14 项 + 1 行 `devecocli` INFO；缺输入/缺工具记 SKIP + 修法，不会整条消失。
用它当「runner 预检」比散装 `which` 更接近工具自己的口径：`doctor` exit 0 = 无 FAIL（WARN 允许），
1 = 有 FAIL，2 = 用法错误。

### 3.3 环境变量与 secret

| 名称 | 用途 | 取值来源 |
|---|---|---|
| `APK2HAP_DEVICE` | 打开 `tests/ui-check.test.ts` 的真机 smoke（§1.2 表第 11 条门控） | 仓库/组织 secret，或 runner 的环境文件 |
| `ARKTS_DEVICE_TEST_HDC` | 显式指定 `tests/device-test.test.ts` 真机 `--check` 用的 `hdc` 路径（§1.2 表第 10 条门控的第一候选） | runner 本地路径 |
| `HDC` / `--hdc` | `device-test`、`ui-check` 的 hdc 路径 | runner 本地路径 |
| `OHOS_BASE_SDK_HOME` | SDK 根；也是 `hdc` 与 `Emulator` 的默认搜索根 | runner 本地路径 |
| `HVIGOR_HOME` | hvigor node_modules 目录；`doctor` 的 `env-align` 会与 `--hvigor` 比对 | runner 本地路径 |
| `NODE_HOME` | 构建子进程的 node 目录 | 通常 `/usr/bin` |
| `DEVECO_EMULATOR` | 显式指定 `Emulator` 可执行文件（`--cold` 用） | runner 本地路径 |

注：`case` 与 `arkts-query` 不再内置任何默认绝对路径（issue #26）。`case` 的 refs/sdk/hvigor 按
「显式 flag → env → cwd 向上约定目录 → SDK 布局推导」解析，解析不到就给 SKIP + 可行动原因（exit 3）；
`arkts-query` 未给 `--sdk` 且未设 `$OHOS_BASE_SDK_HOME` 时直接 exit 2。runner 上请显式设上表变量，
否则拿到的是 SKIP 而不是静默降级。

`ui-check` 解析 `Emulator` 的顺序（源码 `src/device/ui-check.ts:908-925`）：
`$DEVECO_EMULATOR` → `$OHOS_BASE_SDK_HOME/emulator/Emulator` → `$OHOS_BASE_SDK_HOME/tools/emulator/Emulator`
→ `/opt/deveco-sdk/emulator/Emulator` → `PATH` 里的 `Emulator`。找不到时 `--cold` 直接判
`exit 3`（环境不可用），并提示「设 `$DEVECO_EMULATOR`，或把 `Emulator` 放进 PATH」。

> **勘误（重要）**：issue 背景里提到 `APK2HAP_EMULATOR_IMAGE` 这个变量——**当前仓库没有任何代码读它**
> （全仓检索 0 命中）。模拟器**镜像**不由环境变量选择，而是绑定在实例上：`ui-check --cold` 只执行
> `Emulator -start <instance> -noWindow -hdcPort <port>`，实例名由 `--emulator-instance` 给，
> 实例与镜像必须先建好。建/删实例是 `Emulator` 自己的子命令（`Emulator -help` 实测：
> `-create <name> -deviceType <type> -osVersion <version>`、`-delete <name>`、`-list [-details]`、
> `-imageList [-downloaded <true/false>]`），`apk2hap` 不代管实例生命周期。

### 3.4 在这个 runner 上跑哪些 job

建议**单独一个 `device` job**，不进分支保护的必需检查，让普通 PR 的反馈时间不变：

- 触发：`workflow_dispatch`，或 PR 带 `device-test` 标签时；
- 不阻塞普通 PR：它不在 required checks 里，红只表示「设备链路这次没过」，需要人看；
- 步骤顺序：`doctor`（预检）→ `device-test --check`（只验连接与系统信息）→ `device-test`（装/启/截图）
  → `ui-check`（首屏断言；有镜像时用 `--cold`）。

`device-test` 实测参数（`node cli/device-test.ts --help`）：

```bash
node cli/device-test.ts --target <ip:port> --check            # 只检查连接/系统信息，exit 0/1
node cli/device-test.ts --target <ip:port> --hap <app.hap> --install \
     --bundle <bundleName> --screenshot out/device.png --json
```

`ui-check` 实测参数（`node cli/ui-check.ts --help`）：

```bash
node cli/ui-check.ts --target <ip:port> --bundle <bundleName> --json
node cli/ui-check.ts --target 127.0.0.1:10500 --bundle <bundleName> \
     --cold --emulator-instance "<实例名>" --snapshots out/ui-check --json
```

`--cold` 的两个硬约束（源码 `src/device/ui-check.ts:1400-1414`、`:56-57`）：
`--cold` 必须配 `--emulator-instance`（反之亦然），且 `--target` 的端口必须落在
**10000–16555**（Emulator `-hdcPort` 的取值范围）；越界直接 `exit 2`（用法错误）。
冷启动等待上限写在代码里，超时报文会给出「实测冷启动到首次可 dump 约 72s」的参照。

workflow 片段（**未实装，需 Lead 审核后加入**，本文不改 `ci.yml`）：

```yaml
# 未实装，需 Lead 审核后加入 .github/workflows/ci.yml
  device:
    name: device (self-hosted)
    runs-on: [self-hosted, linux, x64, harmony-device]
    timeout-minutes: 30
    # 只允许同仓分支 + 显式标签，fork PR 一律不派（见 §4）
    if: >
      github.event_name == 'workflow_dispatch' ||
      (github.event_name == 'pull_request' &&
       github.event.pull_request.head.repo.full_name == github.repository &&
       contains(github.event.pull_request.labels.*.name, 'device-test'))
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - uses: actions/setup-node@v4
        with:
          node-version: '24.x'
      - name: install
        run: npm ci --no-audit --no-fund
      - name: doctor preflight
        env:
          OHOS_BASE_SDK_HOME: ${{ vars.OHOS_BASE_SDK_HOME }}
          HVIGOR_HOME: ${{ vars.HVIGOR_HOME }}
          NODE_HOME: ${{ vars.NODE_HOME }}
        run: node cli/doctor.ts --sdk "$OHOS_BASE_SDK_HOME" --hvigor "$HVIGOR_HOME"
      - name: device connect
        env:
          APK2HAP_DEVICE: ${{ secrets.APK2HAP_DEVICE }}
        run: node cli/device-test.ts --target "$APK2HAP_DEVICE" --check --json
      - name: device install + launch + screenshot
        env:
          APK2HAP_DEVICE: ${{ secrets.APK2HAP_DEVICE }}
        run: |
          set -euo pipefail
          node cli/device-test.ts --target "$APK2HAP_DEVICE" \
            --hap out/harmony/entry-default-signed.hap --install \
            --bundle "$APK2HAP_BUNDLE" --screenshot out/device.png --json
```

编排口径以 `--help` 为准：HAP 路径、`bundleName`、能力名按实际工程填，不要照抄上面的占位路径。

---

## 4. 安全：PUBLIC 仓不要给 fork PR 派 self-hosted runner

本仓是 **PUBLIC**，self-hosted runner 是「自家机器」。给不受信任的 PR 代码执行权限 = 把内网、
凭据、宿主文件系统一起交出去；GitHub 官方对 self-hosted runner 的说明也强调这一点
（`https://docs.github.com/en/actions/hosting-your-own-runners/managing-self-hosted-runners/about-self-hosted-runners`，
「review the security hardening」一节）。

### 4.1 硬判据

```yaml
if: >
  github.event.pull_request.head.repo.full_name == github.repository
```

只有**同仓分支**的 PR 才可能进 self-hosted job；来自 fork 的 PR（`head.repo.full_name` 是对方仓库）
一律不派。再叠加 `contains(github.event.pull_request.labels.*.name, 'device-test')`：标签只有维护者能打，
等于第二道人工闸。

### 4.2 别踩的三个坑

1. **`pull_request_target` + checkout PR head**：等于把不受信任代码拿到特权上下文里跑，比不用还糟。
   设备 job 只用 `pull_request`。
2. **凭据随 checkout 落地**：`actions/checkout` 默认把 token 写进 `.git/config`，PR 代码可读。
   用 `persist-credentials: false`（片段里已加）。
3. **runner 上放长期 secret**：`APK2HAP_DEVICE` 之类用 secret 注入，但设备地址本身不是密钥；
   真要是密钥（签名口令），只在 `environment` 保护 + 人工审批下注入，不要做仓库级 secret。

### 4.3 runner 侧加固

- 专用低权用户跑 runner，不要用日常账号；
- job 结束清理 workspace 与 `out/`（本项目产物都落 `out/`，且 `out/` 是 gitignored）；
- 能用 ephemeral / 容器化 runner 就用——一次 job 一个干净环境，避免上一个 job 的残留被下一个读到；
- 设备与 runner 同一台机器时，写明「这台机器上的真机不是共享资源」，避免被人手动 `hdc` 抢占。

---

## 5. 判据：退出码怎么变成 job 结论

两个设备命令的退出码是**不同口径**，不要套用：

| 命令 | rc | 含义 |
|---|---|---|
| `device-test` | 0 | 所有请求步骤成功 |
| | 1 | 任一失败/超时（安装失败、启动失败、hilog 断言失败） |
| | 2 | 用法/前置缺失（**含找不到 `hdc`**） |
| `ui-check` | 0 | 全部 route PASS |
| | 1 | 任一 FAIL（内容判据没过：节点数、`litPct`、动作 diff、forbid 日志） |
| | 2 | 用法/前置缺失（参数不合法、`--cold` 端口越界、缺 `--bundle`、**`--cold` 的实例不存在**） |
| | 3 | **环境不可用**：实例健康前置失败（dump 空树或截图全黑）或 `--cold` 的 Emulator 启动失败/实例未就绪超时（实例不存在属 2） |

### 5.1 「环境不可用 → exit 3 不算回归失败」在 CI 里怎么算

这句话是给**本地/开发机**用的：`exit 3` 表示「这次没验」，不是「产品坏了」。在
**专用 self-hosted runner** 上语义要反过来：

- runner 本身就是该 job 的被测环境（预装 SDK/Emulator/驱动/真机连接）的一部分；
- 所以 `exit 3` 在 CI 里不是「跳过」，而是**runner 不健康**；
- 正确做法：`exit 3` 判红，并在注解里把它标成 `env-unusable`（infra），与 `exit 1`（regression）区分开，
  否则设备掉线会永久静默地不验证——又回到「CI 全绿但什么都没验」。

建议的映射（`set -euo pipefail` + 显式分支）：

```bash
set +e
node cli/ui-check.ts --target "$APK2HAP_DEVICE" --bundle "$BUNDLE" --json
rc=$?
set -e
case "$rc" in
  0) echo "::notice::ui-check PASS" ;;
  1) echo "::error title=regression::ui-check FAIL（内容判据未过）"; exit 1 ;;
  2) echo "::error title=usage::ui-check 参数/前置错误"; exit 1 ;;
  3) echo "::error title=env-unusable::runner/设备环境不可用（ENV_UNUSABLE）"; exit 1 ;;
  *) echo "::error::未知退出码 $rc"; exit 1 ;;
esac
```

### 5.2 别只看 rc

rc 之外必须读内容：

- `ui-check` 的健康前置是「dump 节点数 ≥ 20 且截图非全黑」，`force-stop` 后的空树（`rc=0`、~420 B）
  必须被判成 `ENV_UNUSABLE`；
- `device-test` 的报告要落盘（`--report`）再上传 artifact，否则 job 红了只剩一行 stderr；
- 失败时上传 `out/logs/device-test.log`、`out/logs/ui-check.log` 与 `out/ui-check/<bundle>/` 快照，
  与现有两个 job 的 `upload failure logs`（`if: failure()`）保持同一习惯。

---

## 6. 落地清单（本文不直接改 `ci.yml`）

1. Lead 审核 §3.4 的 `device` job 片段 → 合入 `ci.yml`；
2. 建 `device-test` label（维护者手动打，作为第二道闸）；
3. 注册 runner：打 `harmony-device`（真机）/ `harmony-emulator`（模拟器）标签，按 §3.2 预装；
4. 在 PR 描述里固定写 §2.3 的验证范围段；
5. 把 `device` job 加进分支保护的「可选但非必需」位置（或不加），明确它不阻塞普通 PR；
6. 若要覆盖 §1.2/§1.3 里其余 14 条，需要**另行决策**是否在 runner 上放
   `/mnt/d/Project/legado-with-MD3` 语料副本——这是数据供给问题，不是 runner 问题。
