# 发布（tag → GitHub Release）

本文描述本仓的发布形态：**推一个 annotated tag，CI 从该 commit 重建产物并创建 GitHub Release**。
对应工作流 `.github/workflows/release.yml`。

> **状态**：工作流已落库，但**尚未在真实 tag 上跑过**（本仓当前 0 tag / 0 release）。
> 首次发版请按 §2 走一遍，失败按 §4 处理。
>
> **npm 发布未启用**：`package.json:4` 是 `"private": true`，`npm publish` 会直接被拒；registry 上
> 查 `apk2hap-cli` 也是 404。§5 只写「要开需要先满足什么」，本仓当前不发布到 npm。

---

## 1. 为什么要打 tag，而不是手动传包

手工 `gh release create` + 本地 `npm pack` 上传，问题不在麻烦，在**不可证明**：传上去的那个 tgz 是
某台机器上的文件，没法证明它就是该 commit 构建出来的。tag 驱动的发布把这些钉住：

| 手段 | 钉住什么 |
|---|---|
| push tag 触发 | 发布对象是一个 commit，不是一个目录；产物在 CI 干净环境里从该 commit 重建 |
| tag 名 == `package.json` version（硬门） | 不会出现「tag 写 v0.2.1、包内版本 0.2.0」这种对不上的发布 |
| commit 必须在 `origin/main` 历史里（硬门） | 不能从随手分支打 tag 发版 |
| `--verify-tag` | release 必须挂在**已存在**的远端 tag 上，不让 `gh` 自己补一个 tag |
| 拆 build / publish、写权限只给 publish | 构建期只有 `contents: read`；`checkout` 不落凭据，npm 生命周期脚本摸不到可写 token |
| `--generate-notes` | notes 由 GitHub 按 commit 生成，不手抄 |
| `node scripts/release-check.mjs` | 版本号在仓里的 12 处声明必须与 `package.json` 一致 |

两道硬门都是 **fail-closed**：不满足就让 job 红，不降级成 warning。

---

## 2. 发版流程（五步）

### 2.1 bump 版本并让 12 处声明对齐

版本号不是单一来源：`package.json`、`package-lock.json`（根 + `packages[""]` 两处）、
`README.md` 与 `README.zh-CN.md`（各 4 处：Status 行、`npm pack` 注释、`npm i -g` 命令、
`apk2hap --version` 示例行）、`AGENTS.md` §5 表格里的「当前 x.y.z」。

改完用校验脚本逐处核对（以 `package.json` 为唯一真值）：

```bash
node scripts/release-check.mjs          # 人读：逐处 ok/fail + 文件:行
node scripts/release-check.mjs --json   # 结构化结果
```

退出码：**0 = 全部对齐 / 1 = 有漂移 / 2 = 用法错误或前置缺失（缺文件、`package.json` 不可解析）**。
红了就按输出的 `文件:行` 改，改完再跑一遍，直到 `12/12 处对齐`。

> 脚本只扫上面列出的文件。fixtures 里的版本号（例如 `tests/case-digest.test.ts` 沙箱自带的
> `0.2.0`）与本包版本无关，**不**参与判定。

### 2.2 走 PR 合入 main

分支保护的三个必需检查（`test (node 24.x)`、`test (node 26.x)`、`package (install-form contract)`）
必须绿。只允许 squash 合并。

### 2.3 打 annotated tag

```bash
git switch main && git pull --ff-only
git tag -a v0.2.1 -m "apk2hap-cli 0.2.1"
git tag -n9 v0.2.1                      # 复核 tag 名与注释
```

tag 名必须与 `package.json` 的 version 严格对应：version `0.2.1` ↔ tag `v0.2.1`（硬门 1）。
用 annotated tag（`-a`）而不是轻量 tag：它带 tagger 与一句人写的说明，`git tag -n9` / `git describe`
能直接看出这次发的是什么。**release notes 本身由工作流用 `--generate-notes` 按 commit 生成**，
不依赖 tag 注释（`--notes-from-tag` 是另一条可选路子，当前没开）。

### 2.4 push tag（这一步才是「发版」）

```bash
git push origin v0.2.1
```

### 2.5 CI 自动出 release

push tag 触发 `release` 工作流。工作流拆成两个 job：`build`（`contents: read`）与
`publish`（`needs: build`、`contents: write`）。写权限只出现在 publish job，`checkout` 一律
`persist-credentials: false`——token 不落进 `.git/config`，构建期的 npm 生命周期脚本也就摸不到它。

**job `build`（任一步失败即停）**

| 步骤 | 判据 |
|---|---|
| checkout（`fetch-depth: 0`、`persist-credentials: false`） | 历史要给 `merge-base` 与 notes 用 |
| setup node `24.x` | `engines` 要求 `>=22.13` |
| meta | 把 `dry_run` 暴露成 job output，供 publish 判断 |
| guard：dispatch 只能排演 | `workflow_dispatch` + `dry_run != true` 直接失败 |
| guard：tag == version | tag 名 ≠ `v` + `package.json` version 即失败（**在 `npm ci` 之前**，打错 tag 不该先跑完安装） |
| guard：HEAD 在 `origin/main` 历史里 | `git rev-parse HEAD` 后 `git merge-base --is-ancestor`，不通过即失败 |
| `npm ci` | 锁文件必须一致 |
| `node scripts/release-check.mjs` | 12 处版本声明必须与真值一致，rc≠0 即失败 |
| `npm test` | 全量套件；若干环境门控用例在 CI 里 skip 属预期，失败才算红 |
| `npm pack`（不解析 stdout） | prepack 会往 stdout 打状态行，会把 `--json` 冲成非 JSON（#54）。改为清空目标目录后取其中唯一 `*.tgz`，零个或多个显式报错，再 `sha256sum` 落 `.sha256` |
| `pack-install-check`（`--no-case`） | 打包 → 装临时前缀 → `--list`/`--help`/`--version` 契约 |
| upload artifact `release-assets` | tgz + `.sha256` 两个文件 |

**job `publish`（`needs: build`）**

| 步骤 | 判据 |
|---|---|
| download artifact `release-assets` | 取回上一步上传的 tgz 与 `.sha256` |
| `gh release create` | `--verify-tag --generate-notes --title <tag>`，附两个资产。该 job 不 checkout，必须设 `GH_REPO`，否则 gh 在非 git 目录里报 `fatal: not a git repository`（#56） |

### 2.6 排演（不发版）

在 Actions 页对 `release` 点 **Run workflow**（`dry_run` 默认 `true`），或：

```bash
gh workflow run release --ref main -f dry_run=true
gh workflow run release --ref main -f dry_run=true -f tag=v0.2.1   # 连两条硬门一起预演
```

排演跑的是同一个 `build` job（`npm ci` / 版本漂移守卫 / 全量测试 / 打包 / 安装形态自检全跑），
只有 `publish` job 被跳过，所以在 job summary 里能看到 tgz 名与 sha256，但**不产生 tag、不产生 release**。

两条硬门在排演下按 `tag` 输入决定是否执行：

| 排演输入 | 硬门行为 |
|---|---|
| `tag` 非空（如 `v0.2.1`） | 用该输入跑「tag == version」与「HEAD 在 origin/main」两条校验；不通过**照样失败**——这正是排演的意义 |
| `tag` 留空 | 两条硬门跳过，job summary 显式写「**未验证** tag/version 与 main 归属」，并打一条 `guards-not-verified` warning |

`dry_run=false` 的 dispatch 会被 guard 直接挡下——没有 tag 就没有可发布的版本号。

---

## 3. 产物与校验

一次成功发布产生三个东西：

| 产物 | 说明 |
|---|---|
| `apk2hap-cli-<version>.tgz` | `npm pack` 的产物；`dist/` 由 `prepack` → `scripts/build-dist.mjs` 生成后入包 |
| `apk2hap-cli-<version>.tgz.sha256` | `sha256sum` 输出，格式 `<hash>  <文件名>` |
| Release 页 | 两个资产 + `--generate-notes` 生成的 notes |

安装与自证：

```bash
# 校验下载物（hash 文件与 tgz 放同一目录）
sha256sum -c apk2hap-cli-0.2.1.tgz.sha256

# 装到任选前缀
npm i -g --prefix "$HOME/.local" apk2hap-cli-0.2.1.tgz

# 首行是版本，次行是构建标识（12 位 sha）
apk2hap --version
```

装包时的 `postinstall` 会把 `skills/apk2hap` 装到 `~/.agents/skills/apk2hap/`（存在
`~/cc-switch/skills` 时改到那里；`APK2HAP_SKILLS_DIR` 可覆盖）。装包自检/CI 必须带
`APK2HAP_SKIP_SKILL_INSTALL=1`，否则会写真实 `$HOME`。npm 12 默认拦安装脚本（`postinstall`
会打印 install-scripts 警告而不执行）。这不影响最终结果：首次运行任意 `apk2hap` 命令时
分发器会按标记补装一次（静默、失败不影响命令）。要一次性验证真装可加
`--dangerously-allow-all-scripts`，或装完在包目录里手动跑 `node bin/install-skills.mjs`。

CI 里跑的是安装形态自检的**无 case** 形态：

```bash
node scripts/pack-install-check.mjs --no-case
```

本地全量（去掉 `--no-case`）会多跑一条真实 case 的 `adapt`/`diff` 两阶段——那是 CI 不跑的部分，
需要更彻底的验证时在本地跑。

---

## 4. 失败重跑

### 4.1 按失败点分诊

| 失败步骤 | 处理 |
|---|---|
| guard：tag ≠ version | **不要**改 tag 名去凑。检查 `package.json` 是否 bump 后忘了推、或打 tag 时手滑。删 tag 重打（§4.2） |
| guard：commit 不在 main | tag 打在分支提交上。合入 main 后在 main 的提交上重新打 tag |
| `npm test` | 真红就修代码走 PR，修完重新 bump tag（同版本号不可复用，见 §6） |
| `npm pack` / install-form | 多半是 `prepack`/`dist` 问题；本地 `npm run build:dist` 复现后修 |
| `gh release create` | 见 §4.2：先确认远端是否已有同名 release |

### 4.2 重跑口径：先删干净，再重跑

同名 release 已存在时 `gh release create` 会失败——**不要靠重复 create 硬闯**，先决定是「保留 tag 重传资产」
还是「连 tag 一起重来」：

```bash
# 只删 release，保留 tag（随后在 Actions 页 Re-run failed jobs）
gh release delete v0.2.1 --yes

# 连 tag 一起删（tag 要重打，走完整流程）
gh release delete v0.2.1 --yes --cleanup-tag
git push origin :refs/tags/v0.2.1    # 若 --cleanup-tag 没删掉远端 tag
git tag -d v0.2.1                    # 清本地
```

要点：

- 已发布的 tag **不要** `git tag -f` 改指向：改写已推送的 tag 会让别人手里的 tag 与本仓分叉。
  正确做法是删远端 tag 后重打。
- 资产上传失败但 release 已建：删 release 后重新触发，不要在旧 release 上手工补传——
  手工补的文件失去「由 CI 从该 commit 重建」的可证明性。
- `concurrency` 是 `cancel-in-progress: false`：正在传资产时不会被打断，但**同一 ref 的新任务会排队**，
  别在第一个还没结束时反复点重跑。

---

## 5. npm 发布未启用

### 5.1 现状

- `package.json:4` 为 `"private": true` ⇒ `npm publish` 直接拒绝。
- registry 上 `apk2hap-cli` 从未发布（404）。
- 本仓无 `NPM_TOKEN`、无 publish job；`release.yml` 只创建 GitHub Release，不碰 registry。

### 5.2 要开需要先满足

1. **撤掉 `private`**（删除或改 `false`），否则 publish 必失败；
2. **定包名**：无 scope 的 `apk2hap-cli` 需先确认在 registry 可用；也可评估 scoped 名
   （如 `@<owner>/apk2hap-cli`）——scoped 包便于权限收敛，但要同步 `bin` 名、安装命令与
   README/AGENTS 里的命令口径（命令表以 `--list` 为准）；
3. **凭据**：`NPM_TOKEN`（granular / automation token）或改用 npm **trusted publishing**（OIDC，免长期 token）；
4. **provenance**：`npm publish --provenance --access public`，要求工作流有 `id-token: write` 权限
   且仓库公开；
5. **publish job**：单独一个 job（不塞进本工作流），失败口径与回滚见 §6。

---

## 6. 回滚

| 目标 | 做法 | 注意 |
|---|---|---|
| 撤 release | `gh release delete v0.2.1 --yes` | 默认保留 tag；要连 tag 撤加 `--cleanup-tag` |
| 撤 tag | `git push origin :refs/tags/v0.2.1` + `git tag -d v0.2.1` | 已推送 tag 不要用 `-f` 改写 |
| 用户回退 | `npm i -g --prefix <prefix> apk2hap-cli-<旧版本>.tgz` | 本工具**没有自动更新**，回退就是重装旧 tgz |
| 代码回滚 | revert commit → 走 PR → **再 bump 一个 patch 版本**重新发 | 版本号单调：已发布过的版本号不复用，否则同名资产内容会变 |

代码回滚 ≠ 版本回滚。已经发出去的 `v0.2.1` 永远是那个 commit 的产物；要修就发 `v0.2.2`。

---

## 7. 依据的文档

以下链接在写本文时实测可访问（HTTP 200），内容以各家现行文档为准：

| 主题 | 链接 |
|---|---|
| `GITHUB_TOKEN` 与 `permissions`（为什么创建 release 要 `contents: write`） | https://docs.github.com/en/actions/concepts/security/github_token |
| 事件触发（`push` 带 `tags` 过滤器） | https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows |
| `gh release create` 参数（`--verify-tag`、`--generate-notes`、资产上传） | https://cli.github.com/manual/gh_release_create |
| npm provenance（`--provenance`） | https://docs.npmjs.com/generating-provenance-statements |
| npm trusted publishing（OIDC，免长期 token） | https://docs.npmjs.com/trusted-publishers |

工作流内用到的命令，其参数以本机实测 `gh release create --help` / `gh release delete --help` /
`gh workflow run --help` 的输出为准；`gh release create` 在附加资产时的行为是「先建 draft →
逐个上传 → 发布」，不是单一原子操作，这也是 §4.2 要求先删干净再重跑的原因。
