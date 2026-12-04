#!/usr/bin/env node
/**
 * bin/install-skills.mjs —— npm postinstall 入口：把随包发布的 skills/apk2hap 放到 agent 技能目录。
 *
 * 位置规则（与 src/skills/install-skills.ts 一致）：
 *   1) APK2HAP_SKILLS_DIR（支持 ~）  2) <home>/cc-switch/skills 存在则用它  3) <home>/.agents/skills
 *
 * 硬约束：任何异常只往 stderr 打一行警告并 exit 0 —— 技能装不上不能挡住工具本身（npm install 必须成功）。
 * 跳过：npm install --ignore-scripts，或 APK2HAP_SKIP_SKILL_INSTALL=1。
 * 手动重装：node bin/install-skills.mjs [--dry-run] [--json]（装好后在包目录下跑）。
 */
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const USAGE = [
  '用法：node bin/install-skills.mjs [--dry-run] [--json] [--help]',
  '',
  '把随包发布的 skills/apk2hap 装到技能目录（npm postinstall 自动调用）：',
  '  1) APK2HAP_SKILLS_DIR 指定的目录（支持 ~ 展开）',
  '  2) 若 <home>/cc-switch/skills 存在，用它',
  '  3) 否则 <home>/.agents/skills',
  '',
  '每份技能装成 <目标>/apk2hap/，并写 <目标>/apk2hap/.install.json（版本与来源）。',
  '跳过：npm install --ignore-scripts，或 APK2HAP_SKIP_SKILL_INSTALL=1。',
  '手动重装：node bin/install-skills.mjs（装好后在包目录下跑）。',
  '',
  '退出码：恒为 0 —— 技能装不上不影响工具本身，失败只打一行 stderr 警告。',
].join('\n');

function parseArgs(argv) {
  const options = { dryRun: false, json: false, help: false };
  for (const arg of argv) {
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else process.stderr.write('apk2hap: 忽略未知参数 ' + arg + '（技能安装不因参数错误失败）\n');
  }
  return options;
}

/** 装出来的包只有 dist/*.js；源码树只有 src/*.ts。两条都试，都失败就抛给外层降级。 */
async function loadLibrary() {
  const candidates = [
    join(PKG_ROOT, 'dist', 'src', 'skills', 'install-skills.js'),
    join(PKG_ROOT, 'src', 'skills', 'install-skills.ts'),
  ];
  let lastError = null;
  for (const candidate of candidates) {
    try {
      return await import(pathToFileURL(candidate).href);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error('找不到 install-skills 实现（dist 与 src 都没有）');
}

function describe(outcome) {
  if (outcome.skipped) {
    const why = outcome.skipReason === 'skip-env'
      ? 'APK2HAP_SKIP_SKILL_INSTALL=1'
      : '包内没有 skills/apk2hap';
    return 'apk2hap 技能安装：跳过（' + why + '）';
  }
  const report = outcome.report;
  const target = outcome.target;
  return 'apk2hap 技能 → ' + report.targetDir +
    (report.dryRun ? '（dry-run，未改盘）' : '') +
    '：' + String(report.files) + ' 个文件，版本 ' + report.version +
    (target === null ? '' : '（规则 ' + target.reason + '）');
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(USAGE);
    return;
  }
  const library = await loadLibrary();
  const home = process.env.HOME !== undefined && process.env.HOME !== '' ? process.env.HOME : homedir();
  const outcome = library.installSkillsFromPackage({
    pkgRoot: PKG_ROOT,
    home,
    env: process.env,
    dryRun: options.dryRun,
  });
  if (options.json) process.stdout.write(JSON.stringify(outcome, null, 2) + '\n');
  else console.log(describe(outcome));
}

main().then(() => {
  process.exitCode = 0;
}).catch((error) => {
  console.error('apk2hap: 技能安装失败已跳过（不影响工具本身）：' + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 0;
});
