## 这个 PR 做了什么

<!-- 一句话；若是修复，写清触发条件 -->

## 改动范围

- [ ] 只动同一片（`cli/` / `src/` / `tests/` / `rules/` / `cases/` / `docs/`），未混入无关格式化
- [ ] 未提交 `.agents/`、`out/`、`dist/`、`cases/*/ts/`

## 门禁

- [ ] `flow gate run precommit` 本地通过
- [ ] `npm test` 本地通过（CI 也会跑，但本地跑过才提交）
- [ ] 若新增/改名子命令：`apk2hap --list` 的条数与 `skills/apk2hap/references/commands.md`、README 命令表已同步
- [ ] 若改了安装形态相关文件：`node scripts/pack-install-check.mjs` 通过

## 契约影响

- [ ] 未改变现有子命令名、flag、退出码、JSON 字段
- [ ] 有改变（在此逐条列出，并说明是否向后兼容）：

## 测试

<!-- 新增/修改的测试文件与用例数；如只跑子集，写清为什么 -->
