#!/usr/bin/env node
/**
 * templates/kotlin-harness/whitespace/harness.ts —— whitespace 类：TS/JS 侧镜像 harness。
 *
 * 与 harness.kt 逐字对应：同输入文件、同五列口径、同 ASCII JSON 编码（键序与转义都相同）。
 * 目的是让 compare.mjs 能逐字段比出「同一段语料在两侧各得到什么」，而不是比出编码噪声。
 *
 * 运行：node harness.ts [cases.generated.json]（默认读本目录的 cases.generated.json）
 * stdout：恰好一个 JSON 值 + 换行；两次运行必须逐字节相同。
 *
 * 口径（JS 侧对应实现，见 scripts/semantic-corpus.mjs 的 whitespace rationale）：
 *   trimmed         s.trim()（ES WhiteSpace，含 U+FEFF / Zs）
 *   trimmedLength   trimmed.length（UTF-16 单元数）
 *   isEmpty         s.length === 0                    ← Kotlin isEmpty()
 *   isBlank         s.trim().length === 0             ← Kotlin isBlank()
 *   splitSegments   s.split(/\s+/).length            ← Kotlin split(Regex("\\s+")).size
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

interface WsFields {
  trimmed: string;
  trimmedLength: number;
  isEmpty: boolean;
  isBlank: boolean;
  splitSegments: number;
}

interface Case {
  id: string;
  valueKind: string;
  inputEscaped: string;
}

/** 只输出 ASCII：控制字符、\u007f 以上、" 和 \ 都写成小写 \uXXXX（与 Kotlin AsciiJson.quoted 逐字一致）。 */
function quoted(value: string): string {
  let out = '"';
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code === 0x22 || code === 0x5c || code < 0x20 || code > 0x7e) {
      out += '\\u' + code.toString(16).padStart(4, '0');
    } else {
      out += value[index];
    }
  }
  return out + '"';
}

function number(value: number): string {
  return String(value);
}

function bool(value: boolean): string {
  return value ? 'true' : 'false';
}

function measure(input: string): WsFields {
  const trimmed = input.trim();
  return {
    trimmed,
    trimmedLength: trimmed.length,
    isEmpty: input.length === 0,
    isBlank: trimmed.length === 0,
    splitSegments: input.split(/\s+/).length,
  };
}

/** 固定键序编码：trimmed / trimmedLength / isEmpty / isBlank / splitSegments。 */
function encodeFields(fields: WsFields): string {
  return (
    '{"trimmed":' + quoted(fields.trimmed) +
    ',"trimmedLength":' + number(fields.trimmedLength) +
    ',"isEmpty":' + bool(fields.isEmpty) +
    ',"isBlank":' + bool(fields.isBlank) +
    ',"splitSegments":' + number(fields.splitSegments) +
    '}'
  );
}

function fieldOf(line: string, key: string): string {
  const match = new RegExp('"' + key + '":"([^"]*)"').exec(line);
  if (match === null) throw new Error('cases 行缺少字段 ' + key + '：' + line);
  return match[1];
}

function parseCases(text: string): Case[] {
  const cases: Case[] = [];
  for (const line of text.split('\n')) {
    if (!line.includes('"id":"')) continue;
    cases.push({ id: fieldOf(line, 'id'), valueKind: fieldOf(line, 'valueKind'), inputEscaped: fieldOf(line, 'inputEscaped') });
  }
  if (cases.length === 0) throw new Error('cases 里没有任何条目');
  return cases;
}

/** 解码 \uXXXX（生成端只产出这一种转义）；其它反斜杠形式直接报错，不做猜测。 */
function unescapeAscii(text: string): string {
  let out = '';
  let index = 0;
  while (index < text.length) {
    const ch = text[index];
    if (ch === '\\' && index + 1 < text.length && text[index + 1] === 'u') {
      if (index + 6 > text.length) throw new Error('\\u 转义不完整：' + text);
      out += String.fromCharCode(parseInt(text.slice(index + 2, index + 6), 16));
      index += 6;
      continue;
    }
    out += ch;
    index += 1;
  }
  return out;
}

function main(): void {
  const path = process.argv[2] ?? join(HERE, 'cases.generated.json');
  const cases = parseCases(readFileSync(path, 'utf8'));
  const parts: string[] = [];
  for (const testCase of cases) {
    if (testCase.valueKind !== 'stringEscaped') {
      process.stderr.write('VALUE_KIND_UNSUPPORTED: ' + testCase.valueKind + '（条目 ' + testCase.id + '）\n');
      process.exit(3);
    }
    parts.push(quoted(testCase.id) + ':' + encodeFields(measure(unescapeAscii(testCase.inputEscaped))));
  }
  process.stdout.write('{"class":"whitespace","entries":{' + parts.join(',') + '}}\n');
}

main();
