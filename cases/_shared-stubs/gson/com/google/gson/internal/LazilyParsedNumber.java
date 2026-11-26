package com.google.gson.internal;

import java.math.BigDecimal;

/** apk2hap 共享 stub：LazilyParsedNumber（保留原始词法，toString 原样返回）。 */
public final class LazilyParsedNumber extends Number {

    private final String value;

    public LazilyParsedNumber(String value) {
        this.value = value;
    }

    @Override
    public int intValue() {
        return new BigDecimal(value).intValue();
    }

    @Override
    public long longValue() {
        return new BigDecimal(value).longValue();
    }

    @Override
    public float floatValue() {
        return Float.parseFloat(value);
    }

    @Override
    public double doubleValue() {
        return Double.parseDouble(value);
    }

    @Override
    public String toString() {
        return value;
    }
}
