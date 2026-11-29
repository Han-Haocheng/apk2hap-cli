/**
 * .gitignore 夹具物化：把「应被 .gitignore 命中」的样本与祖先夹具的 .git 桩在测试运行时就地补齐。
 *
 * 为什么必须运行时造（而不是靠仓里本来就有）：
 *   1. 这几份样本按设计永远进不了 git 历史 —— 它们正是被夹具自己的 .gitignore（`generated/`、
 *      `outputs/`）排除的对象；被忽略的目录 git 根本不会进去，所以连取反规则也救不回来。
 *      filter-repo 切仓 / 全新 clone 之后它们必然缺失，用例就会红（不是断言错，是样本没了）。
 *   2. gitignore-ancestor 的「仓库根」靠 <fixture>/repo/.git 目录标记，而 git 拒收任何含 .git 的路径。
 * 因此测试自带夹具：缺什么补什么（幂等，已存在的不动），运行完照旧被 .gitignore 挡住，不产生库内噪声。
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURES = fileURLToPath(new URL('../fixtures/', import.meta.url));

/** 相对 tests/fixtures/ 的路径 → 内容；内容与用例里的期望值（平台 import 计数、取反保留项）对应。 */
const SAMPLES = {
  'detect-stack/gitignore-detect/generated/Gen.kt':
    'package gen\nimport android.app.Activity\nimport androidx.annotation.NonNull\nimport com.google.android.gms.common.GooglePlayServicesUtil\nclass Gen\n',
  'detect-stack/gitignore-negate/outputs/drop.kt':
    'package outputs\nimport android.app.Activity\nimport androidx.annotation.NonNull\nclass Drop\n',
  'detect-stack/gitignore-negate/outputs/keep.kt': 'package outputs\nobject Keep\n',
  'detect-stack/policy-skip/generated/w.kt':
    'package gen\nimport android.app.Activity\nclass W\n',
  'gitignore-ancestor/repo/app/src/generated/Foo.kt':
    'package gen\nimport android.app.Activity\nclass Foo\n',
  /** 仅作「向上找 .git 仓库根」的标记，不是可用仓库（findGitignoreRoot 只判存在性）。 */
  'gitignore-ancestor/repo/.git/HEAD': 'ref: refs/heads/main\n',
};

/** 补齐夹具（幂等）。返回本次实际补写的相对路径，便于排查。 */
export function ensureGitignoreFixtures() {
  const created = [];
  for (const [rel, content] of Object.entries(SAMPLES)) {
    const abs = join(FIXTURES, rel);
    if (existsSync(abs)) continue;
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
    created.push(rel);
  }
  return created;
}
