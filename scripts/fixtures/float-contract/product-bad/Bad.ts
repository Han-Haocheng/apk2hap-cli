/**
 * 夹具：必须报出的 double 语义写入点（与 product-clean、product-unknown 对照）。
 * 每条都对应 scripts/float-contract.mjs 的一个 reason；本文件断言 7 违规、0 表外计数。
 */
export function dirty(metrics: AudioMetrics, seed: number): void {
  metrics.gain = 0.1; // literal-drift：0.1 在 binary32 不精确
  const box = {
    peak: 0.3, // literal-drift：对象字面量属性
  };
  metrics.peak = metrics.peak / 3; // divide-writeback
  AudioState.lastGain += 0.1; // accumulate-writeback
  metrics.volume = Math.sqrt(2); // math-writeback
  const exactHalf = 0.5; // 二进分数：精确，不参与违规
  mix(0.3, exactHalf, 1); // param-number：第 0 个实参
  mix(1, Math.sqrt(seed), 1); // param-number：第 1 个实参
  void box;
}
