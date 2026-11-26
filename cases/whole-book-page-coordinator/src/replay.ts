import {
  ChapterLengthInfo,
  CoroutineScope,
  EstimateCompleted,
  ChapterCorrected,
  ExactChapterPageCountEntity,
  InMemoryExactChapterPageCountDao,
  InMemoryPageEstimateCalibrationStore,
  NoneExactChapterPageCountStore,
  PageEstimateCalibration,
  PageEstimateConfig,
  NonePageEstimateMetrics,
  type PageEstimateCalibrationStore,
  type PageEstimateMetric,
  type PageEstimateMetrics,
  WholeBookPageCoordinator,
  WholeBookPageState,
  appDb,
  roomExactChapterPageCountStore,
  type ChapterPageEstimator,
} from "./wholeBookPageCoordinator.ts";

type Page = { text: string };
type Scenario = { scenario: string; pages: Page[] };

const scenarios: Scenario[] = [];

function rec(name: string, text: string): void {
  let current: Scenario | undefined = undefined;
  for (const item of scenarios) {
    if (item.scenario === name) current = item;
  }
  if (current === undefined) {
    current = { scenario: name, pages: [] };
    scenarios.push(current);
  }
  current.pages.push({ text: text });
}

function hex(value: bigint): string {
  return BigInt.asUintN(64, value).toString(16);
}

function roundToIntFloat(value: number): number {
  return Math.round(value);
}

function cal(calibration: PageEstimateCalibration): string {
  return "fitted=" + String(calibration.fitted) + "|n=" + String(calibration.sampleCount) +
    "|slope=" + String(roundToIntFloat(Math.fround(calibration.slope * 1000))) +
    "|intercept=" + String(roundToIntFloat(Math.fround(calibration.intercept * 1000)));
}

function state(value: WholeBookPageState | null): string {
  if (value === null) return "null";
  return "cur=" + String(value.currentPage) + "/" + String(value.totalPages) +
    "|chap=" + String(value.chapterPage) + "/" + String(value.chapterPageCount) +
    "|exact=" + String(value.currentChapterExact) +
    "|prev=" + String(value.allPreviousChaptersExact) +
    "|est=" + String(value.estimated);
}

function bucketLine(store: InMemoryPageEstimateCalibrationStore): string {
  const parts: string[] = [];
  for (const bucket of store.buckets()) parts.push("b" + hex(bucket) + "{" + cal(store.get(bucket)) + "}");
  return parts.join(";");
}

class RecordingMetrics implements PageEstimateMetrics {
  readonly items: PageEstimateMetric[] = [];

  record(metric: PageEstimateMetric): void {
    this.items.push(metric);
  }
}

function lastEstimate(metrics: RecordingMetrics): EstimateCompleted {
  const metric = metrics.items[metrics.items.length - 1];
  if (!(metric instanceof EstimateCompleted)) throw new Error("expected EstimateCompleted");
  return metric;
}

function lastCorrected(metrics: RecordingMetrics): ChapterCorrected {
  const metric = metrics.items[metrics.items.length - 1];
  if (!(metric instanceof ChapterCorrected)) throw new Error("expected ChapterCorrected");
  return metric;
}

class NoneCalibrationStore implements PageEstimateCalibrationStore {
  get(bucket: bigint): PageEstimateCalibration {
    return new PageEstimateCalibration();
  }

  record(bucket: bigint, estimatedPages: number, realPages: number): PageEstimateCalibration {
    return new PageEstimateCalibration();
  }
}

function config(): PageEstimateConfig {
  return new PageEstimateConfig({
    readerType: 1,
    textSizePx: 40,
    textHeightPx: 60,
    lineSpacingPx: 10,
    paragraphSpacingPx: 20,
    titleTextSizePx: 44,
    titleTextHeightPx: 64,
    titleLineSpacingPx: 8,
    titleTopSpacingPx: 30,
    titleBottomSpacingPx: 30,
    endPaddingPx: 100,
    contentWidthPx: 1000,
    contentHeightPx: 1600,
    fontKey: "f1",
    titleFontKey: "t1",
    letterSpacing: 0.5,
    paragraphIndent: "\\u3000",
    titleMode: 2,
    doublePage: false,
    useZhLayout: true,
    textFullJustify: true,
    imageLayoutKey: "img",
    contentKey: "c1",
    titleLayoutKey: "tl",
    adaptSpecialStyle: true,
  });
}

function chapters(): ChapterLengthInfo[] {
  return [
    new ChapterLengthInfo(0, "c0", 4, true, 1500, 11n),
    new ChapterLengthInfo(1, "c1", 6, true, 3000, 22n),
    new ChapterLengthInfo(2, "c2", 3, false, 800, 33n),
    new ChapterLengthInfo(3, "c3", 5, true, null, null),
  ];
}

function newDao(): InMemoryExactChapterPageCountDao {
  const dao = new InMemoryExactChapterPageCountDao();
  appDb.exactChapterPageCountDao = dao;
  return dao;
}

// s1 估算完成：签名/桶、未知长度回退、初始页数
const dao1 = newDao();
const metrics1 = new RecordingMetrics();
const cal1 = new InMemoryPageEstimateCalibrationStore();
let changed1 = 0;
const coord1 = new WholeBookPageCoordinator(
  new CoroutineScope("Default"),
  null,
  cal1,
  roomExactChapterPageCountStore,
  metrics1,
  () => {
    changed1 += 1;
  },
);
const cfg = config();
const gen1 = coord1.requestEstimate(cfg, "book-1", null, () => chapters());
rec("s1_estimate_total", "gen=" + String(gen1) + "|has=" + String(coord1.hasEstimate()) +
  "|sig=" + hex(cfg.layoutSignature) + "|bucket=" + hex(cfg.calibrationBucket));
rec("s1_estimate_total", "state0=" + state(coord1.getState(0, 0)) + "|state3=" + state(coord1.getState(3, 0)));
const m1 = lastEstimate(metrics1);
rec("s1_estimate_total", "metric=chapters:" + String(m1.chapterCount) + ",known:" + String(m1.knownLengthCount) +
  ",total:" + String(m1.totalPages) + ",cal{" + cal(m1.calibration) + "}");
rec("s1_estimate_total", "changed=" + String(changed1));

// s2 单章校正
coord1.correctChapter(2, 3, gen1);
rec("s2_correct_chapter", "state2=" + state(coord1.getState(2, 0)));
rec("s2_correct_chapter", "state1=" + state(coord1.getState(1, 0)));
const m2 = lastCorrected(metrics1);
rec("s2_correct_chapter", "metric=idx:" + String(m2.chapterIndex) + ",est:" + String(m2.estimatedPages) +
  ",real:" + String(m2.realPages) + ",abs:" + String(m2.absoluteError) + ",after{" + cal(m2.calibrationAfter) + "}");
rec("s2_correct_chapter", "changed=" + String(changed1) + "|saved=" + String(dao1.rows.length));

// s3 四次校正后拟合生效
coord1.correctChapter(0, 5, gen1);
coord1.correctChapter(1, 8, gen1);
coord1.correctChapter(3, 5, gen1);
rec("s3_fitted", "buckets=" + bucketLine(cal1));
rec("s3_fitted", "state0=" + state(coord1.getState(0, 0)) + "|state3=" + state(coord1.getState(3, 0)));
rec("s3_fitted", "saved=" + String(dao1.rows.length) + "|changed=" + String(changed1));

// s4 长度更新（未精确章）
const dao4 = newDao();
let changed4 = 0;
const coord4 = new WholeBookPageCoordinator(
  new CoroutineScope("Default"),
  null,
  new InMemoryPageEstimateCalibrationStore(),
  roomExactChapterPageCountStore,
  new NonePageEstimateMetrics(),
  () => {
    changed4 += 1;
  },
);
const gen4 = coord4.requestEstimate(cfg, "book-4", null, () => chapters());
const before4 = coord4.getState(3, 0);
coord4.updateChapterLength(3, 5000, gen4);
rec("s4_update_length", "before=" + state(before4) + "|after=" + state(coord4.getState(3, 0)));
const after4 = coord4.getState(3, 0);
rec("s4_update_length", "beforeCount=" + String(before4 === null ? null : before4.chapterPageCount) +
  "|afterCount=" + String(after4 === null ? null : after4.chapterPageCount));
const changedAfterFirst = changed4;
coord4.updateChapterLength(3, 5000, gen4);
rec("s4_update_length", "changed=" + String(changed4) + "|noopDelta=" + String(changed4 - changedAfterFirst));

// s5 内容哈希变化使精确章失效
const dao5 = newDao();
const coord5 = new WholeBookPageCoordinator(
  new CoroutineScope("Default"),
  null,
  new InMemoryPageEstimateCalibrationStore(),
  roomExactChapterPageCountStore,
);
const gen5 = coord5.requestEstimate(cfg, "book-5", null, () => chapters());
coord5.correctChapter(1, 9, gen5);
rec("s5_invalidate_exact", "exactBefore=" + String(coord5.isChapterExact(1, gen5)) + "|" + state(coord5.getState(1, 0)));
coord5.updateChapterContent(1, 3000, 99n, gen5);
rec("s5_invalidate_exact", "exactAfter=" + String(coord5.isChapterExact(1, gen5)) + "|" + state(coord5.getState(1, 0)));
rec("s5_invalidate_exact", "deleted=" + dao5.deletedChapterIds.join(",") + "|saved=" + String(dao5.rows.length));

// s6 初始化前的待应用校正
const dao6 = newDao();
const cal6 = new InMemoryPageEstimateCalibrationStore();
const coord6 = new WholeBookPageCoordinator(
  new CoroutineScope("Default"),
  null,
  cal6,
  roomExactChapterPageCountStore,
);
const gen6 = coord6.requestEstimate(cfg, "book-6", null, () => {
  coord6.correctChapter(0, 5, coord6.generation);
  return chapters();
});
rec("s6_pending_correction", "gen=" + String(gen6) + "|" + state(coord6.getState(0, 0)));
rec("s6_pending_correction", "buckets=" + bucketLine(cal6));

// s7 初始化前的待应用长度更新
newDao();
const coord7 = new WholeBookPageCoordinator(
  new CoroutineScope("Default"),
  null,
  new InMemoryPageEstimateCalibrationStore(),
  roomExactChapterPageCountStore,
);
const gen7 = coord7.requestEstimate(cfg, "book-7", null, () => {
  coord7.updateChapterLength(2, 4000, coord7.generation);
  return chapters();
});
rec("s7_pending_length", "gen=" + String(gen7) + "|" + state(coord7.getState(2, 0)));
rec("s7_pending_length", "state3=" + state(coord7.getState(3, 0)));

// s8 无内容长度、无回退长度 → DEFAULT_CHAPTER_LENGTH
const coord8 = new WholeBookPageCoordinator(
  new CoroutineScope("Default"),
  null,
  new InMemoryPageEstimateCalibrationStore(),
  new NoneExactChapterPageCountStore(),
);
const gen8 = coord8.requestEstimate(cfg, "book-8", null, () => [
  new ChapterLengthInfo(0, "n0", 4, true, null),
  new ChapterLengthInfo(1, "n1", 4, false, null),
]);
rec("s8_default_fallback", "gen=" + String(gen8) + "|" + state(coord8.getState(0, 0)) + "|" + state(coord8.getState(1, 0)));

// s9 缓存精确页数命中 + 过期条目清理
const dao9 = newDao();
dao9.rows.push(new ExactChapterPageCountEntity("book-9", "c2", 2, 33n, cfg.layoutSignature, 15, 12, 100));
dao9.rows.push(new ExactChapterPageCountEntity("book-9", "c1", 1, 999n, cfg.layoutSignature, 15, 20, 100));
const metrics9 = new RecordingMetrics();
const coord9 = new WholeBookPageCoordinator(
  new CoroutineScope("Default"),
  null,
  new InMemoryPageEstimateCalibrationStore(),
  roomExactChapterPageCountStore,
  metrics9,
);
const gen9 = coord9.requestEstimate(cfg, "book-9", null, () => chapters());
rec("s9_cached_exact", "gen=" + String(gen9) + "|exact2=" + String(coord9.isChapterExact(2, gen9)) + "|" +
  state(coord9.getState(2, 0)));
rec("s9_cached_exact", "deleted=" + dao9.deletedChapterIds.join(",") + "|rows=" + String(dao9.rows.length));
const m9 = lastEstimate(metrics9);
rec("s9_cached_exact", "total=" + String(m9.totalPages));

// s10 代际守卫
const coord10 = new WholeBookPageCoordinator(
  new CoroutineScope("Default"),
  null,
  new InMemoryPageEstimateCalibrationStore(),
  new NoneExactChapterPageCountStore(),
);
const genA = coord10.requestEstimate(cfg, "book-10", null, () => chapters());
const genB = coord10.requestEstimate(cfg, "book-10", null, () => chapters());
const beforeState = state(coord10.getState(2, 0));
coord10.correctChapter(2, 99, genA);
coord10.updateChapterLength(0, 9000, genA);
rec("s10_generation_guard", "genA=" + String(genA) + "|genB=" + String(genB) + "|now=" + String(coord10.generation));
rec("s10_generation_guard", "before=" + beforeState + "|after=" + state(coord10.getState(2, 0)));
rec("s10_generation_guard", "exactOld=" + String(coord10.isChapterExact(2, genA)) +
  "|exactNew=" + String(coord10.isChapterExact(2, genB)));

// s11 await/clear
const coord11 = new WholeBookPageCoordinator(
  new CoroutineScope("Default"),
  null,
  new InMemoryPageEstimateCalibrationStore(),
  new NoneExactChapterPageCountStore(),
);
const gen11 = coord11.requestEstimate(cfg, "book-11", null, () => chapters());
const awaited = coord11.awaitInitialized(gen11);
const awaitedStale = coord11.awaitInitialized(gen11 - 1n);
rec("s11_await_clear", "awaited=" + String(awaited) + "|stale=" + String(awaitedStale) +
  "|has=" + String(coord11.hasEstimate()));
coord11.clear();
const afterClear = coord11.awaitInitialized(gen11);
rec("s11_await_clear", "cleared:has=" + String(coord11.hasEstimate()) + "|state=" + state(coord11.getState(0, 0)) +
  "|gen=" + String(coord11.generation) + "|awaitOld=" + String(afterClear));

// s12 estimator 注入 + 冷启动 ceil
const constant: ChapterPageEstimator = {
  estimate: (input) => 2.5,
};
const coord12 = new WholeBookPageCoordinator(
  new CoroutineScope("Default"),
  constant,
  new NoneCalibrationStore(),
  new NoneExactChapterPageCountStore(),
);
const gen12 = coord12.requestEstimate(cfg, "book-12", null, () => [
  new ChapterLengthInfo(0, "x0", 1, true, 10),
  new ChapterLengthInfo(1, "x1", 1, true, 10),
  new ChapterLengthInfo(2, "x2", 1, true, 10),
]);
rec("s12_estimator_override", "gen=" + String(gen12) + "|" + state(coord12.getState(0, 0)) + "|" +
  state(coord12.getState(2, 0)));
const counts12: string[] = [];
for (let index = 0; index < 3; index++) {
  const s = coord12.getState(index, 0);
  if (s !== null) counts12.push(String(s.chapterPageCount));
}
rec("s12_estimator_override", "counts=" + counts12.join(","));

process.stdout.write(JSON.stringify(scenarios));
