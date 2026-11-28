/**
 * 退出码单一真源。零副作用：不读写文件、不读环境变量、不注册任何东西，只导出常量与类型。
 *
 * 契约：[gate-exit-codes.md](../../docs/contracts/gate-exit-codes.md)（判定/路由入口）与
 * docs/architecture.zh-CN.md §7「报告、日志与退出码」（全仓约定）。
 *
 * 通用约定：0 成功；1 检查失败或执行错误；2 用法错误或缺少前置；3/4 工具特定结果（不得复用为通用语义）。
 * 判定/路由入口（detect-stack、port 的 L1 栈判定闸门）另用 5（存在外部工具链路线）与 6（无任何可执行部分），
 * 语义见 gate-exit-codes.md §2.1；这两个码不表示工具自身故障。
 *
 * 改动任一码的数值或语义 = 契约变更：先改契约，再改本文件。
 */

/** 退出码并集：0/1/2 通用 + 3/4 工具特定 + 5/6 栈判定。 */
export type ExitCode = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** 判定/路由入口唯一合法集合（gate-exit-codes.md §2.1）。 */
export type GateExitCode = 0 | 1 | 2 | 5 | 6;

/** 0 成功：工具可执行 / 检查通过。 */
export const EXIT_OK = 0;
/** 0 port：该阶段通过。 */
export const EXIT_PASS = 0;

/** 1 通用失败：检查未通过或执行错误。 */
export const EXIT_FAILURE = 1;
/** 1 检查失败（多数工具的既有命名）。 */
export const EXIT_FAIL = 1;
/** 1 读取或解析失败（reporting、adapters 既有命名）。 */
export const EXIT_READ = 1;
/** 1 数字不一致（docs-metrics）。 */
export const EXIT_MISMATCH = 1;
/** 1 输出与基线有差异（corpus）。 */
export const EXIT_DIFF = 1;
/** 1 diff-gate 执行错误。 */
export const EXIT_ERROR = 1;
/** 1 转写失败（adapt-arkts）。 */
export const EXIT_TRANSFORM = 1;
/** 1 运行时失败（detect-stack、triage-boundary）。 */
export const EXIT_RUNTIME = 1;

/** 2 用法错误、输入不合法或缺少前置。 */
export const EXIT_USAGE = 2;
/** 2 detect-stack：输入不合法或无法判定。 */
export const EXIT_UNJUDGEABLE = 2;

/** 3 adapt-arkts：--fail-on-residual 时残留未清零。 */
export const EXIT_RESIDUAL = 3;
/** 3 gen-golden：两次运行输出不稳定。 */
export const EXIT_UNSTABLE = 3;
/** 3 diff-gate：存在 needs-review 警告（--strict 时按 1 处理）。 */
export const EXIT_NEEDS_REVIEW = 3;
/** 3 case：无 FAIL 但必需 stage 因外部前置 SKIP。 */
export const EXIT_NOT_READY = 3;

/** 4 gen-golden：缺少 harness（已写入骨架）。 */
export const EXIT_HARNESS = 4;

/** 5 存在 external 路线：外部工具链执行，已产出交接包（port）。 */
export const EXIT_STACK_EXTERNAL = 5;
/** 5 同上（detect-stack 的既有命名）。 */
export const EXIT_EXTERNAL = 5;
/** 6 本次运行没有任何可执行部分（port）。 */
export const EXIT_STACK_TERMINAL = 6;
/** 6 同上（detect-stack 的既有命名）。 */
export const EXIT_TERMINAL = 6;
