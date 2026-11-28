package demo;

import java.math.BigDecimal;

public class NumericSample {
    float total = 0.0f;

    public int floored(double x) {
        return (int) Math.floor(x);
    }

    public BigDecimal money() {
        return new BigDecimal(0.1);
    }

    public BigDecimal other() {
        return BigDecimal.valueOf(0.1);
    }

    public int cmp(Float a, Float b) {
        return Float.compare(a, b);
    }
}
