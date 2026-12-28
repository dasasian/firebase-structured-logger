pluginManagement {
    includeBuild("firebase-structured-logger-gradle-plugin")
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "fsl-android"

include(":firebase-structured-logger", ":firebase-structured-logger-testing", ":live")
include(":firebase-structured-logger-navigation2", ":firebase-structured-logger-navigation3")
include(":composeTests", ":guide")
