import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    `java-gradle-plugin`
    id("org.jetbrains.kotlin.jvm") version "2.5.0"
}

description = "Uploads the R8 map of an Android app's release, so fsl's receiver reads its stacks."

apply(from = rootDir.parentFile.resolve("publishing.gradle.kts"))

val oldestAndroidGradlePlugin = "8.12.0"
val kotlinOfTheOldestGradle = "2.0.21"
val metadataTheOldestGradleReads = "2.1.0"

gradlePlugin {
    plugins {
        create("fsl") {
            id = "com.dasasian.fsl"
            displayName = "fsl map upload"
            description = project.description
            implementationClass = "com.dasasian.fsl.gradle.FslPlugin"
        }
    }
}

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
    withSourcesJar()
}

kotlin {
    explicitApi()
    coreLibrariesVersion = kotlinOfTheOldestGradle
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
        freeCompilerArgs.add("-Xmetadata-version=$metadataTheOldestGradleReads")
    }
}

dependencies {
    compileOnly("com.android.tools.build:gradle-api:$oldestAndroidGradlePlugin")

    testImplementation("junit:junit:4.13.2")
    testImplementation(gradleTestKit())
}

tasks.test {
    val repository = rootDir.parentFile.parentFile
    val androidSdk = providers.environmentVariable("ANDROID_HOME").orElse("")
    inputs.dir(repository.resolve("go/testdata/r8maps")).withPathSensitivity(PathSensitivity.RELATIVE)
    inputs.file(repository.resolve("kotlin/CAPABILITIES.md")).withPathSensitivity(PathSensitivity.RELATIVE)
    inputs.property("androidSdk", androidSdk)
    systemProperty("fsl.repository", repository.path)
    systemProperty("fsl.plugin", rootDir.path)
    systemProperty("fsl.gradleUserHome", gradle.gradleUserHomeDir.path)
    testLogging { events("failed", "skipped") }
}
