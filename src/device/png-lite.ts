#!/usr/bin/env node
/**
 * png-lite —— 零依赖 PNG 解码，只服务 UI 核查的「截图非全黑」判定。
 *
 * 只用 node:zlib 的 inflateSync，不引入任何第三方包：
 *   - 支持 8-bit、非隔行、颜色类型 0/2/4/6（灰度 / RGB / 灰度+Alpha / RGBA）；
 *   - 逐行还原 PNG 的 5 种行过滤（None/Sub/Up/Average/Paeth）；
 *   - 拒绝 16-bit、调色板、隔行等未实测过的形态，报错说明原因而不是猜。
 *
 * 判定口径（2026-11-29 实测）：每 step 像素采亮度，亮度 `0.299R + 0.587G + 0.114B`，
 * 亮度 >= 8 记为 lit；`litPct < 1%` 或 `mean < 4` 判全黑（全黑实测 litPct=0.18%/mean=0.50，
 * 亮屏实测 100%/148–244）。
 */
import { inflateSync } from 'node:zlib';

/** PNG 文件签名（89 50 4E 47 0D 0A 1A 0A）。 */
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** 采样亮度 >= 该值记为 lit（实测口径，勿随手改）。 */
export const LIT_LUMA_THRESHOLD = 8;
/** 全黑判据：litPct 低于该百分比即全黑。 */
export const BLACK_LIT_PCT = 1;
/** 全黑判据：mean 低于该值即全黑。 */
export const BLACK_MEAN = 4;

export interface DecodedPng {
  width: number;
  height: number;
  /** 每像素通道数：1=灰度，2=灰度+Alpha，3=RGB，4=RGBA */
  channels: number;
  /** IHDR 里的 colorType（0/2/4/6） */
  colorType: number;
  /** 逐行去过滤后的原始样本（不含每行首的 filter 字节） */
  pixels: Uint8Array;
}

export interface LumaSample {
  width: number;
  height: number;
  step: number;
  /** 实际采样到的像素个数 */
  sampled: number;
  /** 采样亮度的算术平均（0–255） */
  mean: number;
  /** 亮度 >= LIT_LUMA_THRESHOLD 的采样点占比（0–100） */
  litPct: number;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function channelsOf(colorType: number): number {
  switch (colorType) {
    case 0: return 1;
    case 2: return 3;
    case 4: return 2;
    case 6: return 4;
    default: throw new Error('PNG 颜色类型不支持：' + colorType + '（只支持 0/2/4/6）');
  }
}

function paeth(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft;
  const dl = Math.abs(estimate - left);
  const du = Math.abs(estimate - up);
  const dul = Math.abs(estimate - upLeft);
  if (dl <= du && dl <= dul) return left;
  if (du <= dul) return up;
  return upLeft;
}

/** 逐行去过滤：raw 为 inflate 后的 IDAT 数据，每行首字节是 filter 类型。 */
function unfilter(raw: Uint8Array, width: number, height: number, channels: number): Uint8Array {
  const stride = width * channels;
  const expected = (stride + 1) * height;
  if (raw.length < expected) {
    throw new Error('PNG 图像数据不完整：需要 ' + expected + ' 字节，实际 ' + raw.length + ' 字节');
  }
  const out = new Uint8Array(stride * height);
  let pos = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[pos];
    pos += 1;
    const rowStart = y * stride;
    const prevStart = rowStart - stride;
    for (let x = 0; x < stride; x++) {
      const value = raw[pos + x];
      const left = x >= channels ? out[rowStart + x - channels] : 0;
      const up = y > 0 ? out[prevStart + x] : 0;
      const upLeft = y > 0 && x >= channels ? out[prevStart + x - channels] : 0;
      let restored: number;
      switch (filter) {
        case 0: restored = value; break;
        case 1: restored = value + left; break;
        case 2: restored = value + up; break;
        case 3: restored = value + ((left + up) >> 1); break;
        case 4: restored = value + paeth(left, up, upLeft); break;
        default: throw new Error('PNG 行过滤类型不支持：' + filter + '（第 ' + y + ' 行）');
      }
      out[rowStart + x] = restored & 0xff;
    }
    pos += stride;
  }
  return out;
}

/**
 * 解码 8-bit 非隔行 PNG。
 * @throws 文件签名/块结构/位深/颜色类型/隔行/行过滤任一不合法，错误信息说明具体原因。
 */
export function decodePng(input: Uint8Array): DecodedPng {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buffer.length < SIGNATURE.length || !buffer.subarray(0, SIGNATURE.length).equals(SIGNATURE)) {
    throw new Error('不是 PNG 文件：文件签名不匹配（可能是 JPEG 或无输出）');
  }

  let offset = SIGNATURE.length;
  let width = 0;
  let height = 0;
  let colorType = -1;
  const idat: Buffer[] = [];
  let sawHeader = false;
  let sawEnd = false;

  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buffer.length) throw new Error('PNG 块 ' + type + ' 数据被截断');
    const data = buffer.subarray(dataStart, dataEnd);
    offset = dataEnd + 4; // 跳过 CRC（不校验：解码目的是采样亮度，CRC 错误由上层截图工具暴露）

    if (type === 'IHDR') {
      if (length < 13) throw new Error('PNG IHDR 块长度不足：' + length);
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const bitDepth = data[8];
      colorType = data[9];
      const compression = data[10];
      const filterMethod = data[11];
      const interlace = data[12];
      if (width <= 0 || height <= 0) throw new Error('PNG 尺寸非法：' + width + 'x' + height);
      if (bitDepth !== 8) throw new Error('PNG 位深不支持：' + bitDepth + '（只支持 8-bit）');
      channelsOf(colorType); // 早失败
      if (compression !== 0 || filterMethod !== 0) {
        throw new Error('PNG 压缩/过滤方法不支持：compression=' + compression + ', filter=' + filterMethod);
      }
      if (interlace !== 0) throw new Error('PNG 隔行扫描不支持：interlace=' + interlace);
      sawHeader = true;
      continue;
    }
    if (type === 'IDAT') {
      idat.push(data);
      continue;
    }
    if (type === 'IEND') {
      sawEnd = true;
      break;
    }
  }

  if (!sawHeader) throw new Error('PNG 缺少 IHDR 块');
  if (idat.length === 0) throw new Error('PNG 缺少 IDAT 块');
  if (!sawEnd) throw new Error('PNG 缺少 IEND 块（文件被截断）');

  const channels = channelsOf(colorType);
  let raw: Uint8Array;
  try {
    raw = new Uint8Array(inflateSync(Buffer.concat(idat)));
  } catch (error) {
    throw new Error('PNG IDAT 解压失败：' + errorText(error));
  }
  const pixels = unfilter(raw, width, height, channels);
  return { width, height, channels, colorType, pixels };
}

/** 按采样步长算亮度统计；step 为 1 时是逐像素全量。 */
export function sampleLuma(input: Uint8Array, step = 4): LumaSample {
  if (!Number.isInteger(step) || step < 1) throw new Error('采样步长必须是 >= 1 的整数：' + String(step));
  const image = decodePng(input);
  const { width, height, channels, pixels } = image;
  const stride = width * channels;
  let sampled = 0;
  let sum = 0;
  let lit = 0;
  for (let y = 0; y < height; y += step) {
    const rowStart = y * stride;
    for (let x = 0; x < width; x += step) {
      const base = rowStart + x * channels;
      let luma: number;
      if (channels === 1 || channels === 2) {
        luma = pixels[base];
      } else {
        luma = (299 * pixels[base] + 587 * pixels[base + 1] + 114 * pixels[base + 2]) / 1000;
      }
      sum += luma;
      if (luma >= LIT_LUMA_THRESHOLD) lit += 1;
      sampled += 1;
    }
  }
  return {
    width,
    height,
    step,
    sampled,
    mean: sampled === 0 ? 0 : sum / sampled,
    litPct: sampled === 0 ? 0 : (lit / sampled) * 100,
  };
}

/** 全黑判据：`litPct < 1%` 或 `mean < 4`（与实测口径一致）。 */
export function isBlackSample(sample: LumaSample): boolean {
  return sample.litPct < BLACK_LIT_PCT || sample.mean < BLACK_MEAN;
}
