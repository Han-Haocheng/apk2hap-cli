package com.google.gson;

import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

/** apk2hap 共享 stub：@SerializedName（只读 value，alternate 保留但不参与匹配）。 */
@Retention(RetentionPolicy.RUNTIME)
@Target({ElementType.FIELD, ElementType.METHOD})
public @interface SerializedName {

    String value();

    String[] alternate() default {};
}
