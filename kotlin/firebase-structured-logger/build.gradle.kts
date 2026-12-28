plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.plugin.compose")
}

description = "fsl for Android: structured logs, user feedback and crash reports from an app to Google Cloud Logging. The guide for coding agents is CAPABILITIES.md at the top of the AAR."

android {
    namespace = "com.dasasian.fsl"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }
    defaultConfig {
        minSdk = 31
        consumerProguardFiles("consumer-rules.pro")
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        aarMetadata { minCompileSdk = 34 }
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
        getByName("test") {
            kotlin.directories.add("src/sharedTest/kotlin")
            kotlin.directories.add("../publicNames")
        }
        getByName("androidTest") { kotlin.directories.add("src/sharedTest/kotlin") }
    }
    testOptions {
        unitTests.all {
            val repository = rootDir.parentFile
            it.inputs.dir(repository.resolve("payload-cases")).withPathSensitivity(PathSensitivity.RELATIVE)
            it.inputs.file(repository.resolve("typescript/src/shared/types.ts")).withPathSensitivity(PathSensitivity.RELATIVE)
            it.systemProperty("fsl.repository", repository.path)
            it.inputs.dir(projectDir.resolve("api")).withPathSensitivity(PathSensitivity.RELATIVE)
        }
    }
}

apply(from = rootDir.resolve("publishing.gradle.kts"))

tasks.withType<Zip>().matching { it.name.startsWith("bundle") && it.name.endsWith("Aar") }.configureEach {
    from(rootDir.resolve("CAPABILITIES.md"))
}

kotlin {
    explicitApi()
}

dependencies {
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.11.0")
    api("androidx.compose.ui:ui:1.6.0")
    implementation("androidx.lifecycle:lifecycle-common:2.6.1")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20250517")
    testImplementation("org.jetbrains.kotlinx:binary-compatibility-validator:0.18.1")
    testImplementation("org.jetbrains.kotlin:kotlin-metadata-jvm:2.5.0")
    testImplementation("org.ow2.asm:asm-tree:9.9.1")

    androidTestImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test:core:1.7.0")
}
