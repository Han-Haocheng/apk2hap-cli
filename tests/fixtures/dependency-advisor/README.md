# dependency-advisor 冻结夹具（legado）

本目录的 `legado-worklist.json` 是 `dependency-advisor` 扫描 legado 真实树的一次**冻结结果**，只保留测试需要的字段，供默认用例毫秒级断言；真实树用例改由 `ARKTS_ADVISOR_FULL=1` 门控。

## 生成方式（复算命令）

```bash
cd /mnt/d/Project/arkts-port
node cli/dependency-advisor.ts --root /mnt/d/Project/legado-with-MD3 --out /tmp/da-legado
# 按字段抽取（id / status / usage.{files,importLines,usageLines} + summary.byStatus）
node out/gen-fixture.mjs /tmp/da-legado/dependency-worklist.json \
  tests/fixtures/dependency-advisor/legado-worklist.json
```

抽取脚本与 `tests/dependency-advisor.test.ts` 的流式读取同构（逐行扫描、不整块读 150MB 工作单）；生成时用 `LEGADO_HEAD` / `LEGADO_BRANCH` 环境变量写入 `_meta`：

```bash
LEGADO_HEAD=$(git -C /mnt/d/Project/legado-with-MD3 rev-parse --short HEAD) \
LEGADO_BRANCH=$(git -C /mnt/d/Project/legado-with-MD3 branch --show-current) \
node out/gen-fixture.mjs <worklist.json> tests/fixtures/dependency-advisor/legado-worklist.json
```

## 采集基线

| 项 | 值 |
|---|---|
| 生成日期 | 2026-11-23 |
| legado 分支 | harmony/ohos7 |
| legado HEAD | d82246f01 |
| 依赖总数 | 250 |
| byStatus | auto 6 / partial 75 / manual 16 / none 153 |

## 字段

- `schema`：1
- `_meta`：生成说明、日期、生成命令、legado root/branch/HEAD
- `summary`：`byStatus` + `gradleFiles` / `sourceFiles` / `versionCatalogs` / `dependencies`
- `dependencies[]`：`id`、`status`、`usage.{files,importLines,usageLines}`
  （**不存**源码树、不存使用点路径、不存 gradle 引用，避免把整棵树带进仓库）

## 刷新约定

legado 树漂移时**只**用上面的命令重生成夹具，并同步 `_meta` 与本 README 的 HEAD/日期。默认用例不读外部树；与真实树对齐靠 `ARKTS_ADVISOR_FULL=1 node --test tests/dependency-advisor.test.ts`（约 52s，接近 60s 单例超时，属手动/定时跑）。易漂计数在用例里用下界/区间断言，`manual` 集合与状态集合仍钉死。
