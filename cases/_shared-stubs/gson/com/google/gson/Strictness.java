package com.google.gson;

/**
 * apk2hap 共享 stub：Strictness。
 * STRICT：拒绝 NaN/Infinity、未加引号的键、单引号、注释、尾逗号。
 * LEGACY_STRICT（默认）：容忍 NaN/Infinity，其余按 STRICT。
 * LENIENT：额外接受单引号、未加引号键、注释、尾逗号。
 */
public enum Strictness {
    LEGACY_STRICT,
    LENIENT,
    STRICT
}
