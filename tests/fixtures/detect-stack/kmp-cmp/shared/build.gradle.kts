plugins {
    kotlin("multiplatform")
    id("org.jetbrains.compose")
    id("com.android.library")
}

kotlin {
    androidTarget()
    ohosArm64()
    ohosX64()
    sourceSets {
        val commonMain by getting
    }
}
