/**
 * 夹具：表外（unknown）符号——默认只计数不判错，--strict 才计为违规。
 */
export function mystery(rate: number): void {
  const thermal = 0.3;
  let drift = Math.sin(rate);
  drift = drift + 0.1;
  void thermal;
}
