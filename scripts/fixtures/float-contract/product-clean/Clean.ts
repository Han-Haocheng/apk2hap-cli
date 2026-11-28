/**
 * 夹具：不应报的写法——整数、二进分数、Math.fround 收缩后、纯整数算术。
 * 断言本文件 0 违规、0 表外计数。
 */
export function clean(metrics: AudioMetrics): void {
  metrics.gain = 3;
  metrics.peak = 0.5;
  metrics.volume = 0;
  metrics.gain = Math.fround(0.1);
  metrics.peak = Math.fround(metrics.peak / 3);
  metrics.gain = 2 + 3;
  AudioState.lastGain += 1;
  const exact = 0.25;
  metrics.peak = exact;
  mix(4, 1, 1);
  mix(Math.fround(0.3), 2, 1);
}
