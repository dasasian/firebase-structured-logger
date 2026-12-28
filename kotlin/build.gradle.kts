buildscript {
    dependencies {
        classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.5.0")
    }
}

plugins {
    id("com.android.application") version "9.5.3" apply false
    id("com.dasasian.fsl") apply false
    id("com.android.library") version "9.5.3" apply false
    id("org.jetbrains.kotlin.plugin.compose") version "2.5.0" apply false
    id("org.jetbrains.kotlin.plugin.serialization") version "2.5.0" apply false
}

tasks.register("publishToFolder") {
    group = "publishing"
    description = "Publishes the libraries and the Gradle plugin to the folder -PfslRepository names."
    listOf("", "-testing", "-navigation2", "-navigation3").forEach {
        dependsOn(":firebase-structured-logger$it:publishAllPublicationsToFolderRepository")
    }
    dependsOn(
        gradle.includedBuild("firebase-structured-logger-gradle-plugin")
            .task(":publishAllPublicationsToFolderRepository"),
    )
}
