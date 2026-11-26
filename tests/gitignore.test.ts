import test from 'node:test';
import assert from 'node:assert/strict';
import { parseGitignore, GitignoreMatcher, readGitignoreFile } from '../src/inventory/gitignore.ts';

/** gitignore 解析/匹配单测：语法清单见 src/inventory/gitignore.ts 头注释。 */

function matcher(...texts: Array<{ baseDir: string; text: string }>): GitignoreMatcher {
  const m = new GitignoreMatcher();
  for (const t of texts) m.addRules(t.baseDir, parseGitignore(t.text, { baseDir: t.baseDir }).rules);
  return m;
}

test('gitignore: 注释/空行与原始模式串保留', () => {
  const parsed = parseGitignore('# comment\n\n   \ngenerated/\n', { baseDir: '' });
  assert.equal(parsed.rules.length, 1);
  assert.equal(parsed.rules[0].raw, 'generated/');
  assert.equal(parsed.rules[0].dirOnly, true);
  assert.equal(parsed.rules[0].negated, false);
  assert.deepEqual(parsed.warnings, []);
});

test('gitignore: 尾部斜杠仅目录、前导斜杠锚定', () => {
  const m = matcher({ baseDir: '', text: 'build/\n/root-only.txt\n' });
  assert.ok(m.isIgnored('build', true), '目录命中 build/');
  assert.equal(m.isIgnored('build', false), null, '同名文件不命中 build/');
  assert.ok(m.isIgnored('build/x', false), '目录子孙命中');
  assert.ok(m.isIgnored('root-only.txt', false), '锚定根命中');
  assert.equal(m.isIgnored('sub/root-only.txt', false), null, '锚定不跨层');
});

test('gitignore: 单星不跨目录、双星跨目录、问号与字符类', () => {
  const m = matcher({ baseDir: '', text: 'src/*.kt\nsrc/**/deep.kt\nfile?.txt\n[ab].log\n' });
  assert.ok(m.isIgnored('src/A.kt', false));
  assert.equal(m.isIgnored('src/nested/B.kt', false), null, '* 不跨 /');
  assert.ok(m.isIgnored('src/deep.kt', false), '** 可匹配零层');
  assert.ok(m.isIgnored('src/a/b/deep.kt', false), '** 跨层');
  assert.ok(m.isIgnored('file1.txt', false));
  assert.equal(m.isIgnored('file12.txt', false), null, '? 单字符');
  assert.ok(m.isIgnored('a.log', false));
  assert.ok(m.isIgnored('b.log', false));
  assert.equal(m.isIgnored('c.log', false), null, '字符类不命中');
});

test('gitignore: 叹号取反（后规则胜出）与可重包含提示', () => {
  const m = matcher({ baseDir: '', text: 'outputs/\n!outputs/keep.kt\n' });
  assert.ok(m.isIgnored('outputs/drop.kt', false), '目录规则覆盖子孙');
  assert.equal(m.isIgnored('outputs/keep.kt', false), null, '取反重新包含');
  assert.equal(m.mightReincludeBelow('outputs'), true, '存在取反 ⇒ 目录不能直接剪枝');
});

test('gitignore: 嵌套 .gitignore 深层优先', () => {
  const m = matcher(
    { baseDir: '', text: 'logs/\n*.tmp\n' },
    { baseDir: 'sub', text: '!keep.tmp\n!logs/\n' },
  );
  assert.equal(m.ruleCount, 4);
  assert.equal(m.isIgnored('sub/keep.tmp', false), null, '子目录取反覆盖祖先');
  assert.ok(m.isIgnored('other.tmp', false), '祖先规则在其它目录仍生效');
  assert.equal(m.isIgnored('sub/logs', true), null, '子目录取反重新包含目录');
  assert.ok(m.isIgnored('logs', true), '根 logs/ 仍被忽略');
});

test('gitignore: 不可读/格式异常降级为空规则 + warning，不抛错', () => {
  const parsed = parseGitignore('a\u0000b', { baseDir: '' });
  assert.deepEqual(parsed.rules, []);
  assert.equal(parsed.warnings.length, 1);
  const missing = readGitignoreFile('/definitely-not-exists/.gitignore', '', '.gitignore');
  assert.equal(missing, null, '文件不存在不是异常');
  const m = new GitignoreMatcher();
  m.addFile('/definitely-not-exists', '', '.gitignore');
  assert.deepEqual(m.warnings, []);
  assert.equal(m.ruleCount, 0);
});
