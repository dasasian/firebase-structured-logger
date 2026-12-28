plugins {
    id("com.android.library")
}

description = "What an app's tests use to read what fsl sent."

android {
    namespace = "com.dasasian.fsl.testing"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }
    defaultConfig {
        minSdk = 31
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        aarMetadata { minCompileSdk = 31 }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
    publishing {
        singleVariant("release") { withSourcesJar() }
    }
}

android {
    sourceSets {
        getByName("test") { kotlin.directories.add("../publicNames") }
    }
    testOptions {
        unitTests.all {
            it.inputs.dir(projectDir.resolve("api")).withPathSensitivity(PathSensitivity.RELATIVE)
        }
    }
}

apply(from = rootDir.resolve("publishing.gradle.kts"))

kotlin {
    explicitApi()
}

dependencies {
    api(project(":firebase-structured-logger"))

    androidTestImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.11.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20250517")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.11.0")
    testImplementation("org.jetbrains.kotlinx:binary-compatibility-validator:0.18.1")
    testImplementation("org.jetbrains.kotlin:kotlin-metadata-jvm:2.5.0")
    testImplementation("org.ow2.asm:asm-tree:9.9.1")
}
