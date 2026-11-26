import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

/**
 * cli/resource-map.ts 契约测试：
 * Manifest 权限/activity/service/receiver/provider、strings/colors、未知属性/Intent filter、
 * 冲突、缺失、确定性、--out 生成 module.json5/string.json/color.json、错误码、不修改输入。
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const cliPath = join(repoRoot, 'cli', 'resource-map.ts');
const NL = String.fromCharCode(10);

interface TestHooks {
  after(fn: () => void): void;
}

function makeTmp(t: TestHooks): string {
  const dir = mkdtempSync(join(tmpdir(), 'arkts-resource-map-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function write(path: string, content: string): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content, 'utf8');
}

function xml(lines: string[]): string {
  return lines.join(NL);
}

function makeProject(t: TestHooks): { dir: string; project: string; out: string } {
  const dir = makeTmp(t);
  const project = join(dir, 'android');
  write(join(project, 'AndroidManifest.xml'), xml([
    '<?xml version="1.0" encoding="utf-8"?>',
    '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.example.demo">',
    '  <uses-permission android:name="android.permission.INTERNET" />',
    '  <uses-permission android:name="android.permission.CAMERA" android:maxSdkVersion="32" />',
    '  <uses-permission android:name="android.permission.SYSTEM_ALERT_WINDOW" />',
    '  <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />',
    '  <uses-feature android:name="android.hardware.camera" android:required="false" />',
    '  <application android:name=".App" android:label="@string/app_name" android:allowBackup="true" android:theme="@style/AppTheme">',
    '    <activity android:name=".MainActivity" android:exported="true" android:label="@string/app_name" android:icon="@mipmap/ic_launcher" android:configChanges="orientation">',
    '      <intent-filter>',
    '        <action android:name="android.intent.action.MAIN" />',
    '        <category android:name="android.intent.category.LAUNCHER" />',
    '        <action android:name="com.example.CUSTOM" />',
    '      </intent-filter>',
    '      <meta-data android:name="meta.key" android:value="meta-value" />',
    '    </activity>',
    '    <activity android:name=".SecondActivity" android:exported="false">',
    '      <intent-filter>',
    '        <action android:name="android.intent.action.VIEW" />',
    '        <category android:name="android.intent.category.DEFAULT" />',
    '      </intent-filter>',
    '    </activity>',
    '    <service android:name=".SyncService" android:exported="false" android:permission="com.example.PERM" />',
    '    <receiver android:name=".BootReceiver" />',
    '    <provider android:name=".FileProvider" android:authorities="com.example.files" />',
    '    <provider android:name=".ShareProvider" android:authorities="com.example.share" android:exported="true" />',
    '  </application>',
    '</manifest>',
    '',
  ]));
  write(join(project, 'res', 'values', 'strings.xml'), xml([
    '<?xml version="1.0" encoding="utf-8"?>',
    '<resources>',
    '  <string name="app_name">Demo &amp; Co</string>',
    '  <string name="greeting">Hello %1$s</string>',
    '  <string name="dup">first</string>',
    '  <string name="dup">second</string>',
    '  <string name="styled">Hello <b>world</b></string>',
    '  <string name="alias">@string/app_name</string>',
    '  <string name="not_translatable" translatable="false">Keep</string>',
    '</resources>',
    '',
  ]));
  write(join(project, 'res', 'values', 'colors.xml'), xml([
    '<?xml version="1.0" encoding="utf-8"?>',
    '<resources>',
    '  <color name="primary">#FF112233</color>',
    '  <color name="accent">@color/primary</color>',
    '  <color name="bad">red</color>',
    '  <color name="primary">#FF445566</color>',
    '</resources>',
    '',
  ]));
  write(join(project, 'res', 'values', 'themes.xml'), xml([
    '<?xml version="1.0" encoding="utf-8"?>',
    '<resources>',
    '  <style name="AppTheme" parent="Theme.Material3.DayNight">',
    '    <item name="android:colorPrimary">@color/primary</item>',
    '  </style>',
    '  <style name="CardStyle">',
    '    <item name="android:padding">8dp</item>',
    '  </style>',
    '</resources>',
    '',
  ]));
  write(join(project, 'res', 'values-zh-rCN', 'strings.xml'), xml([
    '<?xml version="1.0" encoding="utf-8"?>',
    '<resources>',
    '  <string name="app_name">示例</string>',
    '</resources>',
    '',
  ]));
  write(join(project, 'res', 'values-night', 'strings.xml'), xml([
    '<?xml version="1.0" encoding="utf-8"?>',
    '<resources>',
    '  <string name="night_only">night</string>',
    '</resources>',
    '',
  ]));
  write(join(project, 'res', 'values', 'plurals.xml'), xml([
    '<?xml version="1.0" encoding="utf-8"?>',
    '<resources>',
    '  <plurals name="items">',
    '    <item quantity="one">%d item</item>',
    '    <item quantity="other">%d items</item>',
    '  </plurals>',
    '  <plurals name="bad_quantity">',
    '    <item quantity="invalid">x</item>',
    '  </plurals>',
    '</resources>',
    '',
  ]));
  write(join(project, 'res', 'values', 'plurals2.xml'), xml([
    '<?xml version="1.0" encoding="utf-8"?>',
    '<resources>',
    '  <plurals name="items">',
    '    <item quantity="other">conflict</item>',
    '  </plurals>',
    '</resources>',
    '',
  ]));
  write(join(project, 'res', 'values', 'arrays.xml'), xml([
    '<?xml version="1.0" encoding="utf-8"?>',
    '<resources>',
    '  <string-array name="planets">',
    '    <item>Mercury</item>',
    '    <item>@string/app_name</item>',
    '  </string-array>',
    '</resources>',
    '',
  ]));
  write(join(project, 'res', 'values', 'dimens.xml'), xml([
    '<?xml version="1.0" encoding="utf-8"?>',
    '<resources>',
    '  <dimen name="pad">8dp</dimen>',
    '  <dimen name="font">14sp</dimen>',
    '  <dimen name="ref">@dimen/pad</dimen>',
    '  <dimen name="bad">50%</dimen>',
    '</resources>',
    '',
  ]));
  write(join(project, 'res', 'values-sw600dp', 'strings.xml'), xml([
    '<?xml version="1.0" encoding="utf-8"?>',
    '<resources>',
    '  <string name="tablet_only">tablet</string>',
    '</resources>',
    '',
  ]));
  write(join(project, 'res', 'drawable', 'logo.xml'), '<shape xmlns:android="http://schemas.android.com/apk/res/android" />' + NL);
  write(join(project, 'res', 'layout', 'main.xml'), '<layout />' + NL);
  return { dir, project, out: join(dir, 'out') };
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runMap(args: string[], cwd: string): RunResult {
  const res = spawnSync(process.execPath, [cliPath, ...args], { cwd, encoding: 'utf8', timeout: 120000 });
  return { code: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function parseReport(text: string): Record<string, any> {
  return JSON.parse(text) as Record<string, any>;
}

function inputSnapshot(project: string): string {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) files.push(full);
    }
  };
  walk(project);
  files.sort();
  return files.map((file) => file + ':' + readFileSync(file).toString('base64')).join('|');
}

test('基础映射：权限/ability/strings/colors/冲突/manual/agentActions', (t) => {
  const fixture = makeProject(t);
  const res = runMap(['--project', 'android', '--json'], fixture.dir);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const report = parseReport(res.stdout);
  assert.equal(report.tool, 'resource-map');
  assert.equal(report.summary.activities, 2);
  assert.equal(report.summary.services, 1);
  assert.equal(report.summary.receivers, 1);
  assert.equal(report.summary.providers, 2);
  assert.equal(report.summary.permissionsMapped, 3);
  assert.equal(report.summary.permissionsManual, 1);
  assert.equal(report.module.mainElement, 'MainActivity');
  assert.deepEqual(report.module.requestPermissions.map((item: any) => item.name),
    ['ohos.permission.INTERNET', 'ohos.permission.CAMERA', 'ohos.permission.SYSTEM_FLOAT_WINDOW']);
  const main = report.module.abilities.find((ability: any) => ability.name === 'MainActivity');
  assert.equal(main.exported, true);
  assert.equal(main.label, '$string:app_name');
  assert.equal(main.icon, '$media:ic_launcher');
  assert.equal(main.srcEntry, null);
  assert.equal(main.srcEntryStatus, 'manual');
  assert.deepEqual(main.skills, [{ entities: ['entity.system.home'], actions: ['action.system.home'] }]);
  assert.equal(report.module.abilities.find((ability: any) => ability.name === 'SecondActivity').skills.length, 0);
  assert.equal(report.module.extensionAbilities.length, 4);
  assert.deepEqual(report.summary.extensionAbilities, 4);
  assert.equal(report.summary.extensionTypesGenerated, 2);
  assert.equal(report.module.extensionAbilities.find((item: any) => item.name === 'SyncService').extensionType, 'ServiceExtensionAbility');
  assert.equal(report.module.extensionAbilities.find((item: any) => item.name === 'ShareProvider').extensionType, 'DataShareExtensionAbility');
  assert.equal(report.module.extensionAbilities.find((item: any) => item.name === 'FileProvider').extensionType, null);
  assert.equal(report.module.extensionAbilities.find((item: any) => item.name === 'BootReceiver').extensionType, null);

  const actionIds = report.agentActions.map((action: any) => action.id);
  assert.ok(actionIds.includes('permissions-unmapped'));
  assert.ok(report.agentActions.find((action: any) => action.id === 'permissions-unmapped').items.includes('android.permission.POST_NOTIFICATIONS'));
  assert.ok(actionIds.includes('permission-attributes'));
  assert.ok(report.agentActions.find((action: any) => action.id === 'permission-attributes').items.includes('android.permission.CAMERA'));
  assert.ok(actionIds.includes('ability-srcEntry'));
  assert.ok(report.agentActions.find((action: any) => action.id === 'ability-srcEntry').items.includes('MainActivity'));
  assert.ok(actionIds.includes('extension:srcEntry'));
  assert.ok(report.agentActions.find((action: any) => action.id === 'extension:srcEntry').items.includes('SyncService'));
  assert.ok(report.agentActions.find((action: any) => action.id === 'extension:srcEntry').items.includes('ShareProvider'));
  assert.ok(actionIds.includes('extension:type'));
  assert.ok(report.agentActions.find((action: any) => action.id === 'extension:type').items.includes('provider:FileProvider'));
  assert.ok(actionIds.includes('component-attributes'));
  assert.ok(report.agentActions.find((action: any) => action.id === 'component-attributes').items.includes('android:configChanges'));
  assert.ok(!actionIds.includes('resource-dir:values-night'));
  assert.ok(report.manual.some((item: any) => item.kind === 'application-attribute' && /allowBackup/.test(item.raw)));
  assert.ok(report.agentActions.some((action: any) => action.id === 'application-label') === false);
  assert.ok(report.manual.some((item: any) => item.kind === 'intent-filter' && /VIEW/.test(item.reason)));
  assert.ok(report.manual.some((item: any) => /meta-data$/.test(item.kind)));
  assert.ok(report.manual.some((item: any) => item.kind === 'theme'));
  assert.ok(report.manual.some((item: any) => item.kind === 'string-formatting' && item.source === 'styled'));
  assert.ok(report.manual.some((item: any) => item.kind === 'string-attribute' && item.source === 'not_translatable'));

  assert.equal(report.resources.strings.find((bucket: any) => bucket.qualifier === 'base').values
    .find((entry: any) => entry.name === 'app_name').value, 'Demo & Co');
  assert.equal(report.resources.strings.find((bucket: any) => bucket.qualifier === 'base').values
    .find((entry: any) => entry.name === 'alias').value, '$string:app_name');
  assert.equal(report.resources.strings.find((bucket: any) => bucket.qualifier === 'base').values
    .find((entry: any) => entry.name === 'styled').value, 'Hello world');
  assert.equal(report.resources.colors.find((bucket: any) => bucket.qualifier === 'base').values
    .find((entry: any) => entry.name === 'accent').value, '$color:primary');
  assert.equal(report.resources.colors.find((bucket: any) => bucket.qualifier === 'base').values
    .some((entry: any) => entry.name === 'bad'), false);
  assert.ok(report.conflicts.some((conflict: any) => conflict.kind === 'string' && conflict.name === 'dup'));
  assert.ok(report.conflicts.some((conflict: any) => conflict.kind === 'color' && conflict.name === 'primary'));
  assert.ok(report.unsupported.drawables.some((file: string) => file.endsWith('logo.xml')));
  assert.ok(report.unsupported.layouts.some((file: string) => file.endsWith('main.xml')));
});


test('v2：qualifier/plurals/string-array/dimen/权限/extension 类型与 agentAction 最小化', (t) => {
  const fixture = makeProject(t);
  const before = inputSnapshot(fixture.project);
  const report = parseReport(runMap(['--project', 'android', '--json'], fixture.dir).stdout);
  assert.equal(inputSnapshot(fixture.project), before, '不得写输入工程');

  // qualifier：values-night → dark；values-sw600dp 无法确定 → manual + 分组 agentAction
  assert.ok(report.summary.qualifiers >= 3, String(report.summary.qualifiers));
  assert.equal(report.summary.qualifiersManual, 1);
  const darkStrings = report.resources.strings.find((bucket: any) => bucket.qualifier === 'dark');
  assert.ok(darkStrings);
  assert.ok(darkStrings.values.some((entry: any) => entry.name === 'night_only' && entry.value === 'night'));
  assert.ok(report.manual.some((item: any) => item.kind === 'resource-dir' && /values-sw600dp/.test(item.source)));

  // plurals：quantity one/other 生成；非法 quantity 进 manual；重名冲突保留
  const pluralBucket = report.resources.plurals.find((bucket: any) => bucket.qualifier === 'base');
  assert.ok(pluralBucket);
  const items = pluralBucket.values.find((entry: any) => entry.name === 'items');
  assert.deepEqual(items.values, [{ quantity: 'one', value: '%d item' }, { quantity: 'other', value: '%d items' }]);
  assert.ok(report.manual.some((item: any) => item.kind === 'plurals-quantity' && item.source === 'bad_quantity'));
  assert.ok(report.conflicts.some((conflict: any) => conflict.kind === 'plurals' && conflict.name === 'items'));

  // string-array / dimen：直接生成；坏单位进 manual
  const arrayBucket = report.resources.arrays.find((bucket: any) => bucket.qualifier === 'base');
  assert.deepEqual(arrayBucket.values.find((entry: any) => entry.name === 'planets').values, ['Mercury', '$string:app_name']);
  const floatBucket = report.resources.floats.find((bucket: any) => bucket.qualifier === 'base');
  assert.deepEqual(floatBucket.values.map((entry: any) => [entry.name, entry.value]), [
    ['font', '14fp'], ['pad', '8vp'], ['ref', '$float:pad'],
  ]);
  assert.ok(report.manual.some((item: any) => item.kind === 'dimen' && item.source === 'bad'));

  // 权限：新增常见映射生效；未确定权限收敛为一条带 items 的动作
  assert.ok(report.module.requestPermissions.some((item: any) => item.name === 'ohos.permission.SYSTEM_FLOAT_WINDOW'));
  const unmapped = report.agentActions.find((action: any) => action.id === 'permissions-unmapped');
  assert.ok(unmapped);
  assert.ok(unmapped.items.includes('android.permission.POST_NOTIFICATIONS'));

  // extension 类型表：service/provider(exported) 生成，provider(default)/receiver 收敛
  const extensionTypes = report.module.extensionAbilities.map((item: any) => [item.name, item.extensionType]);
  assert.deepEqual(extensionTypes, [
    ['SyncService', 'ServiceExtensionAbility'],
    ['BootReceiver', null],
    ['FileProvider', null],
    ['ShareProvider', 'DataShareExtensionAbility'],
  ]);
  const typed = report.agentActions.find((action: any) => action.id === 'extension:srcEntry');
  assert.deepEqual(typed.items, ['ShareProvider', 'SyncService']);
  const chooser = report.agentActions.find((action: any) => action.id === 'extension:type');
  assert.deepEqual(chooser.items, ['provider:FileProvider', 'receiver:BootReceiver']);

  // agentAction 最小化：机械动作按组收敛（不再逐属性/逐权限/逐文件）
  const ids = report.agentActions.map((action: any) => action.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const prefix of ['attribute:', 'permission:', 'permission-attr:', 'resource-dir:', 'resource-type:', 'srcEntry:', 'intent-filter:', 'uses-feature:']) {
    assert.ok(!ids.some((id: string) => id.startsWith(prefix)), '不应再出现逐项动作：' + prefix);
  }
  const attributes = report.agentActions.find((action: any) => action.id === 'component-attributes');
  assert.ok(attributes.items.includes('android:configChanges'));
  const resourceTypes = report.agentActions.find((action: any) => action.id === 'resource-types');
  assert.ok(resourceTypes.items.includes('plurals'));
  assert.ok(resourceTypes.items.includes('dimen'));
  const resourceDirs = report.agentActions.find((action: any) => action.id === 'resource-dirs');
  assert.ok(resourceDirs.items.includes('values-sw600dp'));
  assert.ok(!resourceDirs.items.includes('values-night'));
  assert.ok(report.agentActions.length < 30, 'agentActions 应明显减少：' + report.agentActions.length);

  const a = runMap(['--project', 'android', '--json'], fixture.dir);
  const b = runMap(['--project', 'android', '--json'], fixture.dir);
  assert.equal(a.stdout, b.stdout, '两次运行逐字节相同');
});

test('--out 生成 module.json5/string.json/color.json，不覆盖非空目录、不修改输入', (t) => {
  const fixture = makeProject(t);
  const before = inputSnapshot(fixture.project);
  const res = runMap(['--project', 'android', '--out', 'out', '--json'], fixture.dir);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.equal(inputSnapshot(fixture.project), before);
  for (const file of ['resource-map.json', 'REPORT.md', 'module.json5', join('resources', 'base', 'element', 'string.json'),
    join('resources', 'base', 'element', 'color.json'), join('resources', 'base', 'element', 'plural.json'),
    join('resources', 'base', 'element', 'strarray.json'), join('resources', 'base', 'element', 'float.json'),
    join('resources', 'zh_CN', 'element', 'string.json'), join('resources', 'dark', 'element', 'string.json')]) {
    assert.ok(existsSync(join(fixture.out, file)), file);
  }
  const module = JSON.parse(readFileSync(join(fixture.out, 'module.json5'), 'utf8'));
  assert.deepEqual(module.module.requestPermissions, [
    { name: 'ohos.permission.INTERNET' },
    { name: 'ohos.permission.CAMERA' },
    { name: 'ohos.permission.SYSTEM_FLOAT_WINDOW' },
  ]);
  assert.deepEqual(module.module.extensionAbilities, [
    { name: 'SyncService', type: 'ServiceExtensionAbility' },
    { name: 'ShareProvider', type: 'DataShareExtensionAbility' },
  ]);
  const pluralOut = JSON.parse(readFileSync(join(fixture.out, 'resources', 'base', 'element', 'plural.json'), 'utf8'));
  assert.deepEqual(pluralOut, [{ name: 'items', value: [{ quantity: 'one', value: '%d item' }, { quantity: 'other', value: '%d items' }] }]);
  const arrayOut = JSON.parse(readFileSync(join(fixture.out, 'resources', 'base', 'element', 'strarray.json'), 'utf8'));
  assert.deepEqual(arrayOut, [{ name: 'planets', value: ['Mercury', '$string:app_name'] }]);
  const floatOut = JSON.parse(readFileSync(join(fixture.out, 'resources', 'base', 'element', 'float.json'), 'utf8'));
  assert.deepEqual(floatOut, [
    { name: 'font', value: '14fp' },
    { name: 'pad', value: '8vp' },
    { name: 'ref', value: '$float:pad' },
  ]);
  const main = module.module.abilities.find((ability: any) => ability.name === 'MainActivity');
  assert.equal(main.srcEntry, undefined);
  assert.equal(main.enabled, undefined);
  assert.equal(main.exported, true);
  const strings = JSON.parse(readFileSync(join(fixture.out, 'resources', 'base', 'element', 'string.json'), 'utf8'));
  assert.ok(strings.some((entry: any) => entry.name === 'app_name' && entry.value === 'Demo & Co'));
  const zh = JSON.parse(readFileSync(join(fixture.out, 'resources', 'zh_CN', 'element', 'string.json'), 'utf8'));
  assert.ok(zh.some((entry: any) => entry.name === 'app_name' && entry.value === '示例'));
  const colors = JSON.parse(readFileSync(join(fixture.out, 'resources', 'base', 'element', 'color.json'), 'utf8'));
  assert.ok(colors.some((entry: any) => entry.name === 'primary' && entry.value === '#FF112233'));
  assert.equal(colors.some((entry: any) => entry.name === 'bad'), false);

  const nonEmpty = join(fixture.dir, 'non-empty');
  mkdirSync(nonEmpty, { recursive: true });
  writeFileSync(join(nonEmpty, 'keep.txt'), 'keep');
  const refused = runMap(['--project', 'android', '--out', 'non-empty'], fixture.dir);
  assert.equal(refused.code, 2);
  assert.equal(readFileSync(join(nonEmpty, 'keep.txt'), 'utf8'), 'keep');

  const inside = runMap(['--project', 'android', '--out', join('android', 'generated')], fixture.dir);
  assert.equal(inside.code, 2);
  assert.equal(existsSync(join(fixture.project, 'generated')), false);

  const empty = join(fixture.dir, 'empty-out');
  mkdirSync(empty, { recursive: true });
  const emptyRun = runMap(['--project', 'android', '--out', 'empty-out'], fixture.dir);
  assert.equal(emptyRun.code, 0, emptyRun.stdout + emptyRun.stderr);
  assert.ok(existsSync(join(empty, 'module.json5')));
});

test('确定性：两次 --json 逐字节相同；值数组按 name 排序', (t) => {
  const fixture = makeProject(t);
  const a = runMap(['--project', 'android', '--json'], fixture.dir);
  const b = runMap(['--project', 'android', '--json'], fixture.dir);
  assert.equal(a.code, 0);
  assert.equal(a.stdout, b.stdout);
  const report = parseReport(a.stdout);
  for (const bucket of report.resources.strings) {
    const names = bucket.values.map((entry: any) => entry.name);
    assert.deepEqual(names, [...names].sort());
  }
  assert.doesNotMatch(a.stdout, /timestamp|generatedAt/);
});

test('缺失 res：成功 + missing/agentAction；坏 XML/缺项目：exit 1/2', (t) => {
  const fixture = makeProject(t);
  const manifestOnly = join(fixture.dir, 'manifest-only');
  write(join(manifestOnly, 'AndroidManifest.xml'), '<manifest package="com.example.min" />' + NL);
  const missingRes = runMap(['--project', 'manifest-only', '--json'], fixture.dir);
  assert.equal(missingRes.code, 0, missingRes.stdout + missingRes.stderr);
  const report = parseReport(missingRes.stdout);
  assert.ok(report.missing.some((item: string) => /res/.test(item)));
  assert.ok(report.agentActions.some((action: any) => action.id === 'res:missing'));

  const bad = join(fixture.dir, 'bad');
  write(join(bad, 'AndroidManifest.xml'), '<manifest><application></manifest>' + NL);
  const badRes = runMap(['--project', 'bad'], fixture.dir);
  assert.equal(badRes.code, 1, badRes.stdout + badRes.stderr);
  assert.match(badRes.stderr, /读取\/解析失败/);

  assert.equal(runMap(['--project', 'nope'], fixture.dir).code, 2);
  assert.equal(runMap(['--project', 'android', '--manifest', 'nope.xml'], fixture.dir).code, 2);
});

test('--report 写 JSON；--out 不在工程内；未知参数 exit 2', (t) => {
  const fixture = makeProject(t);
  const reportPath = join(fixture.dir, 'map.json');
  const res = runMap(['--project', 'android', '--report', reportPath, '--json'], fixture.dir);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.deepEqual(parseReport(readFileSync(reportPath, 'utf8')), parseReport(res.stdout));
  const inside = runMap(['--project', 'android', '--report', join('android', 'x.json')], fixture.dir);
  assert.equal(inside.code, 2);
  assert.equal(runMap(['--project', 'android', '--bogus'], fixture.dir).code, 2);
  assert.equal(runMap(['--help'], fixture.dir).code, 0);
});
