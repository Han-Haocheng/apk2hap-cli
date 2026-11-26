#!/usr/bin/env node
/**
 * gen-cpf-index.mjs — 把 CPF 三方库清单（docs 仓库 README.md 的 markdown 表格）解析成
 * rules/cpf-libraries.json，供后续规则/检索复用。
 *
 * 清单真源: https://raw.gitcode.com/CPF-ApplicationTPC/docs/raw/main/README.md
 * 本地快照: out/research/tpc/README.md（out/ 不入库，脚本默认读它以保证离线可用）
 *
 * 用法:
 *   node scripts/gen-cpf-index.mjs                     # 读本地快照，写 rules/cpf-libraries.json（离线）
 *   node scripts/gen-cpf-index.mjs --stats             # 只打印解析统计，不写文件、不联网
 *   node scripts/gen-cpf-index.mjs --source <path|url> # 覆盖输入（URL 需联网）
 *   node scripts/gen-cpf-index.mjs --out <path>        # 覆盖输出
 *   node scripts/gen-cpf-index.mjs --enrich            # 额外调 ohpm detail API（2s 超时，失败置 null）
 *   node scripts/gen-cpf-index.mjs --allow-unknown-lang  # 未登记的语言值归一为 unknown 而不是报错
 *
 * 幂等: 输出只由输入内容与输入文件的 mtime（generatedAt）决定，同一输入重复生成逐字节相同。
 *       --source 为 URL 时用 SOURCE_DATE_EPOCH（秒）固定 generatedAt，否则取当前时间（不幂等）。
 *
 * 解析要点（清单表格的坑）:
 *   - 表格行尾没有收尾竖线，末列直接以 "\n" 结束；
 *   - 序号在每个 #### 分类内从 1 重置，不能当唯一键；唯一键是包名；
 *   - 包名单元格是 markdown 链接 "[@ohos/xml_js](https://gitcode.com/...)"，真实包名要剥掉方括号；
 *   - 「### 3、开发中」段是另一张 4 列表（序号 | 原库名 | 原库链接 | 描述），没有语言/分类列。
 *
 * 字段语义:
 *   - pkg: 唯一键。主表两段取 markdown 链接文本（@ohos/* 或 C/C++ 库名）；「开发中」段取原库名。
 *   - upstreamName: 只有「开发中」段非空（README 明写「原库名」）；主表两段无上游名字段，置 null。
 *   - lang: 归一取值 arkts | c-cpp | mixed | unknown；「开发中」段没有语言列，归为 unknown。
 *   - ohpm: 默认 null（离线）；只有 --enrich 才填 {version, publishedAt, license}，取不到时为 null。
 */
import { createHash } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(dirname(SELF), '..');

/** 清单真源 URL：写进 source.url，与本次实际读取的路径无关（本地快照只是缓存）。 */
export const SOURCE_URL = 'https://raw.gitcode.com/CPF-ApplicationTPC/docs/raw/main/README.md';
export const DEFAULT_SOURCE = join(REPO_ROOT, 'out', 'research', 'tpc', 'README.md');
export const DEFAULT_OUT = join(REPO_ROOT, 'rules', 'cpf-libraries.json');

/** rules/cpf-libraries.json 的 schema 版本。 */
export const SCHEMA = 1;

/** lang 归一后的合法取值。 */
export const LANG_VALUES = ['arkts', 'c-cpp', 'mixed', 'unknown'];

/** 原始语言列 -> 归一值。清单里目前只出现 ArkTS 与 纯C/C++，其余是按库生态常见写法预留。 */
const LANG_MAP = new Map([
  ['ArkTS', 'arkts'],
  ['ArkTs', 'arkts'],
  ['arkts', 'arkts'],
  ['TS', 'arkts'],
  ['TypeScript', 'arkts'],
  ['ArkTS/TS', 'arkts'],
  ['纯C/C++', 'c-cpp'],
  ['C/C++', 'c-cpp'],
  ['C', 'c-cpp'],
  ['C++', 'c-cpp'],
  ['纯C', 'c-cpp'],
  ['纯C++', 'c-cpp'],
  ['Native', 'c-cpp'],
  ['ArkTS/C++', 'mixed'],
  ['C/C++/ArkTS', 'mixed'],
  ['ArkTS + C++', 'mixed'],
]);

const OHPM_DETAIL = 'https://ohpm.openharmony.cn/ohpmweb/registry/oh-package/openapi/v1/detail/';
const OHPM_TIMEOUT_MS = 2000;
const OHPM_CONCURRENCY = 8;

const USAGE = `用法: node scripts/gen-cpf-index.mjs [选项]

  --source <path|url>   输入清单（默认 out/research/tpc/README.md，离线可用）
  --out <path>          输出 JSON（默认 rules/cpf-libraries.json）
  --source-url <url>    覆盖写进 source.url 的真源地址
  --enrich              调 ohpm detail API 补 ohpm 字段（默认不联网）
  --stats               只打印解析统计，不写文件
  --allow-unknown-lang  未登记的语言值归一为 unknown（默认报错）
  --help                打印本说明`;

/** 把 `| a | b | c` 切成去空白的单元格数组（兼容行尾无收尾竖线）。 */
function splitRow(line) {
  let body = line.trim();
  if (body.startsWith('|')) body = body.slice(1);
  if (body.endsWith('|')) body = body.slice(0, -1);
  return body.split('|').map((cell) => cell.trim());
}

/** 单元格超出行首声明的列数时，把多出来的部分并按回最后一列（简介里出现竖线的情形）。 */
function foldCells(cells, width) {
  if (cells.length === width) return cells;
  if (cells.length < width) return null;
  return [...cells.slice(0, width - 1), cells.slice(width - 1).join('|').trim()];
}

/** 从 "[text](url)" 里剥出 text 与 url；不是链接就返回 null。 */
function parseLink(cell) {
  const match = /\[([^\]]+)\]\(([^)\s]+)\)/.exec(cell);
  if (!match) return null;
  return { text: match[1].trim(), url: match[2].trim() };
}

/** 语言列归一；未登记返回 undefined。 */
export function normalizeLang(raw) {
  return LANG_MAP.get(raw.trim());
}

/**
 * 解析清单 markdown。
 * @param {string} markdown 清单原文
 * @param {{allowUnknownLang?: boolean}} [options] allowUnknownLang=true 时未登记语言值归一为 unknown 而不报错
 * @returns {{libs: Array<object>, errors: Array<{line:number, reason:string, text:string}>, stats: object}}
 */
export function parseManifest(markdown, options = {}) {
  const lines = markdown.split('\n');
  const libs = [];
  const errors = [];
  const seen = new Map();
  const unknownLangs = [];
  const langHistogram = new Map();
  const categoryHistogram = new Map();
  const sections = [];
  let section = '';
  let category = '';
  let table = null;

  const fail = (lineNo, reason, text) => errors.push({ line: lineNo, reason, text: text.slice(0, 120) });

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const lineNo = index + 1;

    const sectionMatch = /^###\s+(.+)$/.exec(line);
    if (sectionMatch) {
      section = sectionMatch[1].replace(/^\d+\s*[、.．]\s*/, '').trim();
      sections.push(section);
      category = '';
      table = null;
      continue;
    }
    const categoryMatch = /^####\s+(.+)$/.exec(line);
    if (categoryMatch) {
      category = categoryMatch[1].trim();
      table = null;
      continue;
    }
    if (!line.startsWith('|')) continue;

    // 表头：靠列名判断这是 5 列主表还是「开发中」的 4 列表。
    if (!table) {
      const header = splitRow(line);
      if (header.includes('包名') && header.includes('语言')) {
        table = { kind: 'plain', width: 5 };
      } else if (header.includes('原库名')) {
        table = { kind: 'wip', width: 4 };
      } else {
        continue;
      }
      continue;
    }
    const cellsRaw = splitRow(line);
    if (cellsRaw.every((cell) => /^:?-{2,}:?$/.test(cell) || cell === '')) continue; // 分隔行
    if (!/^\d+$/.test(cellsRaw[0] ?? '')) continue; // 既不是数据行也不是分隔行

    const cells = foldCells(cellsRaw, table.width);
    if (!cells) {
      fail(lineNo, `列数不足（期望 ${table.width} 列，实际 ${cellsRaw.length} 列）`, line);
      continue;
    }

    if (table.kind === 'plain') {
      const link = parseLink(cells[1]);
      if (!link) {
        fail(lineNo, '包名单元格不是 markdown 链接', line);
        continue;
      }
      if (!category) {
        fail(lineNo, '缺少所属 #### 分类', line);
        continue;
      }
      const lang = normalizeLang(cells[2]);
      if (!lang && !options.allowUnknownLang) {
        fail(lineNo, `未登记的语言值「${cells[2]}」`, line);
        continue;
      }
      if (!lang) unknownLangs.push({ line: lineNo, raw: cells[2] });
      langHistogram.set(cells[2], (langHistogram.get(cells[2]) ?? 0) + 1);
      categoryHistogram.set(category, (categoryHistogram.get(category) ?? 0) + 1);
      const lib = {
        pkg: link.text,
        upstreamName: null,
        lang: lang ?? 'unknown',
        category,
        desc: cells[4],
        repoUrl: link.url,
        ohpm: null,
      };
      record(lib, lineNo);
    } else {
      const name = cells[1];
      const link = parseLink(cells[2]);
      const repoUrl = link ? link.url : cells[2];
      if (!/^https?:\/\//.test(repoUrl)) {
        fail(lineNo, '原库链接不是 http(s) URL', line);
        continue;
      }
      if (!name) {
        fail(lineNo, '原库名为空', line);
        continue;
      }
      categoryHistogram.set(section || '开发中', (categoryHistogram.get(section || '开发中') ?? 0) + 1);
      const lib = {
        pkg: name,
        upstreamName: name,
        lang: 'unknown',
        category: section || '开发中',
        desc: cells[3],
        repoUrl,
        ohpm: null,
      };
      record(lib, lineNo);
    }
  }

  function record(lib, lineNo) {
    const previous = seen.get(lib.pkg);
    if (previous !== undefined) {
      fail(lineNo, `包名重复「${lib.pkg}」，首次出现在第 ${previous} 行`, lib.pkg);
      return;
    }
    seen.set(lib.pkg, lineNo);
    libs.push(lib);
  }

  return {
    libs,
    errors,
    stats: {
      entries: libs.length,
      sections,
      categories: [...categoryHistogram.entries()],
      langsRaw: [...langHistogram.entries()],
      langsNormalized: countBy(libs.map((lib) => lib.lang)),
      unknownLangs,
    },
  };
}

function countBy(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()];
}

/** 把 date 字符串 / 秒或毫秒 epoch 统一成 ISO 字符串；认不出返回 null。 */
function coerceTimestamp(value) {
  if (typeof value === 'string' && value.trim()) {
    const text = value.trim();
    if (/^\d{10}$/.test(text)) return new Date(Number(text) * 1000).toISOString();
    if (/^\d{13}$/.test(text)) return new Date(Number(text)).toISOString();
    const ms = Date.parse(text);
    return Number.isNaN(ms) ? null : new Date(ms).toISOString();
  }
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return new Date(value < 1e12 ? value * 1000 : value).toISOString();
  }
  return null;
}

/** 取 ohpm detail 响应里的 {version, publishedAt, license}；实测字段在 body 下（body.version / body.publishTime / body.license），其余按漂移预留。 */
function pickOhpmFields(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const roots = [payload.body, payload.data, payload.result, payload].filter(
    (item) => item && typeof item === 'object',
  );
  const firstString = (candidates) => {
    for (const root of roots) {
      for (const key of candidates) {
        const value = root[key];
        if (typeof value === 'string' && value.trim()) return value.trim();
      }
    }
    return null;
  };
  const version = firstString(['version', 'latestVersion', 'newestVersion']);
  const firstTimestamp = (candidates) => {
    for (const root of roots) {
      for (const key of candidates) {
        const iso = coerceTimestamp(root[key]);
        if (iso) return iso;
      }
    }
    return null;
  };
  const license =
    firstString(['license', 'licenseName', 'licence']) ??
    (() => {
      for (const root of roots) {
        const value = root.license;
        if (value && typeof value === 'object' && typeof value.name === 'string') return value.name.trim();
      }
      return null;
    })();
  const versions = payload.body && typeof payload.body.versions === 'object' ? payload.body.versions : null;
  const publishedAt = firstTimestamp(['publishedAt', 'publishTime', 'publish_at', 'createdAt', 'created_at', 'time'])
    ?? (version && versions ? coerceTimestamp(versions[version]) : null);
  if (!version && !publishedAt && !license) return null;
  return { version, publishedAt, license };
}

/** 调 ohpm detail API 补一条；任何失败（网络、超时、404、字段缺失）都返回 null。 */
async function fetchOhpm(pkg) {
  try {
    const response = await fetch(OHPM_DETAIL + pkg, {
      signal: AbortSignal.timeout(OHPM_TIMEOUT_MS),
      headers: { accept: 'application/json' },
    });
    if (!response.ok) return null;
    return pickOhpmFields(await response.json());
  } catch {
    return null;
  }
}

/** 固定并发跑 enrich，保持输入顺序。 */
async function enrichAll(libs) {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(OHPM_CONCURRENCY, libs.length) }, async () => {
    for (;;) {
      const current = cursor;
      cursor += 1;
      if (current >= libs.length) return;
      libs[current].ohpm = await fetchOhpm(libs[current].pkg);
    }
  });
  await Promise.all(workers);
  return libs.filter((lib) => lib.ohpm !== null).length;
}

function parseArgs(argv) {
  const options = {
    source: DEFAULT_SOURCE,
    sourceUrl: SOURCE_URL,
    out: DEFAULT_OUT,
    enrich: false,
    stats: false,
    allowUnknownLang: false,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const [name, inline] = arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, undefined];
    const take = () => {
      if (inline !== undefined) return inline;
      index += 1;
      if (index >= argv.length) throw new Error(`${name} 需要一个值`);
      return argv[index];
    };
    if (name === '--source') options.source = take();
    else if (name === '--out') options.out = take();
    else if (name === '--source-url') options.sourceUrl = take();
    else if (name === '--enrich') options.enrich = true;
    else if (name === '--stats') options.stats = true;
    else if (name === '--allow-unknown-lang') options.allowUnknownLang = true;
    else if (name === '--help' || name === '-h') options.help = true;
    else throw new Error(`未知参数: ${arg}`);
  }
  return options;
}

/** 读输入：http(s) 走 fetch，其余当本地路径。 */
async function readSource(source) {
  if (/^https?:\/\//.test(source)) {
    const response = await fetch(source, { headers: { accept: 'text/plain' } });
    if (!response.ok) throw new Error(`拉取清单失败: HTTP ${response.status} ${source}`);
    return { bytes: Buffer.from(await response.arrayBuffer()), generatedAt: null };
  }
  return { bytes: readFileSync(source), generatedAt: new Date(statSync(source).mtimeMs).toISOString() };
}

async function main(argv) {
  const options = parseArgs(argv);
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  const { bytes, generatedAt: mtimeIso } = await readSource(options.source);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const parsed = parseManifest(bytes.toString('utf8'), { allowUnknownLang: options.allowUnknownLang });

  if (options.stats) {
    console.log(JSON.stringify({ source: options.source, sha256, bytes: bytes.length, ...parsed.stats, errors: parsed.errors.length }, null, 2));
    if (parsed.errors.length) {
      for (const error of parsed.errors.slice(0, 20)) console.error(`第 ${error.line} 行: ${error.reason} | ${error.text}`);
      return 1;
    }
    return 0;
  }

  if (parsed.errors.length) {
    for (const error of parsed.errors) console.error(`第 ${error.line} 行: ${error.reason} | ${error.text}`);
    console.error(`解析失败 ${parsed.errors.length} 条，未写出 ${options.out}`);
    return 1;
  }
  if (parsed.stats.unknownLangs.length) {
    console.error(`警告: ${parsed.stats.unknownLangs.length} 条语言值未登记，已归一为 unknown`);
  }

  if (options.enrich) {
    const hit = await enrichAll(parsed.libs);
    console.error(`ohpm enrich: ${hit}/${parsed.libs.length} 命中`);
  }

  const epoch = process.env.SOURCE_DATE_EPOCH;
  const generatedAt = epoch
    ? new Date(Number(epoch) * 1000).toISOString()
    : mtimeIso ?? new Date().toISOString();

  const doc = {
    schema: SCHEMA,
    generatedAt,
    source: { url: options.sourceUrl, sha256, entries: parsed.libs.length },
    libs: parsed.libs,
  };
  const text = `${JSON.stringify(doc, null, 2)}\n`;
  writeFileSync(options.out, text);
  console.log(`${options.out}: ${doc.libs.length} 条, ${Buffer.byteLength(text)} B, source sha256 ${sha256.slice(0, 12)}`);
  return 0;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === pathToFileURL(SELF).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    },
  );
}
