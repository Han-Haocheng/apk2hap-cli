// templates/node-harness/harness.example.mjs —— 最小 golden 骨架，不是业务代码。
// 用法：node cli/gen-golden.ts --lang js-ts --main templates/node-harness/harness.example.mjs --out out/gen-golden/example
// 契约：stdout 只输出一个 JSON 数组 [{scenario, results:[{case, value}]}]；固定输入，两次运行逐字节一致。
//
// 1) 改成目标模块的真实导入（相对路径按 harness 所在位置解析）：
// import { paginate } from '../src/paginate.ts';
//
// 2) 写固定输入场景（每个场景可含多个 case）：
const scenarios = [
  { scenario: 's1', cases: [{ name: 'basic', input: { text: '一二三四五六七八九十', width: 40 } }] },
];

// 3) TODO: 换成目标函数的真实返回值；不要打印其它东西。
const out = scenarios.map((s) => ({
  scenario: s.scenario,
  results: s.cases.map((c) => ({
    case: c.name,
    value: c.input, // TODO: 替换为目标函数调用，例如 paginate(c.input)
  })),
}));

console.log(JSON.stringify(out));
