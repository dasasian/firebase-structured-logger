plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

android {
    namespace = "com.dasasian.fsl.guide"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }
    defaultConfig {
        minSdk = 31
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    testOptions {
        unitTests {
            isIncludeAndroidResources = true
            all {
                it.inputs.file(rootDir.resolve("CAPABILITIES.md")).withPathSensitivity(PathSensitivity.RELATIVE)
                it.inputs.file(rootDir.resolve("gradle.properties")).withPathSensitivity(PathSensitivity.RELATIVE)
                listOf("", "-testing", "-navigation2", "-navigation3").forEach { module ->
                    it.inputs.file(rootDir.resolve("firebase-structured-logger$module/api/public-names.api"))
                        .withPathSensitivity(PathSensitivity.RELATIVE)
                }
                it.inputs.dir(projectDir.resolve("src/test/kotlin")).withPathSensitivity(PathSensitivity.RELATIVE)
                it.systemProperty("fsl.kotlin", rootDir.path)
            }
        }
    }
}

dependencies {
    testImplementation(project(":firebase-structured-logger"))
    testImplementation(project(":firebase-structured-logger-testing"))
    testImplementation(project(":firebase-structured-logger-navigation2"))
    testImplementation(project(":firebase-structured-logger-navigation3"))
    testImplementation("androidx.activity:activity-compose:1.13.0")
    testImplementation("androidx.compose.foundation:foundation:1.13.1")
    testImplementation("androidx.compose.material3:material3:1.4.0")
    testImplementation("androidx.navigation:navigation-compose:2.10.2")
    testImplementation("androidx.navigation3:navigation3-ui:1.2.2")
    testImplementation("androidx.test:core:1.7.0")
    testImplementation("com.google.firebase:firebase-functions:23.0.1")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-play-services:1.11.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.11.0")
    testImplementation("org.jetbrains.kotlinx:kotlinx-serialization-core:1.10.0")
    testImplementation("org.robolectric:robolectric:4.18.1")
}
