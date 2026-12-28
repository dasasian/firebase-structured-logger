plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

description = "Names every screen of a Navigation 3 NavDisplay in fsl's logs."

android {
    namespace = "com.dasasian.fsl.navigation3"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }
    defaultConfig {
        minSdk = 31
        aarMetadata { minCompileSdk = 36 }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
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
    api("androidx.navigation3:navigation3-runtime:1.0.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-core:1.7.3")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.jetbrains.kotlinx:binary-compatibility-validator:0.18.1")
    testImplementation("org.jetbrains.kotlin:kotlin-metadata-jvm:2.5.0")
    testImplementation("org.ow2.asm:asm-tree:9.9.1")
}
