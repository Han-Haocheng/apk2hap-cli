/**
 * 工具内脚本路径解析（对外门面）。
 *
 * 实现在 src/repo-root.ts：沙箱夹具（tests/case.test.ts）按固定名单拷贝 src 依赖，
 * 单开实现模块会让那些用例整片红，所以实现留在 repo-root 里，这里只重新导出同一套 API，
 * 让调用方可以按功能名引用（`from '../tool-script.ts'`）而不必知道它和根解析同源。
 *
 * 契约见 repo-root.ts 的 resolveToolScript：只对相对且以 cli/ | src/ | scripts/ 开头的
 * 工具内脚本生效，候选 <codeRoot>/<rel> → <codeRoot>/dist/<rel，TS 后缀换 .js>，
 * 都不存在则 fail-closed 抛错（报文含两个候选 + 安装形态缺 dist 的提示）。
 */
export { isToolScriptPath, resolveToolScript, toolScriptCandidates } from './repo-root.ts';
