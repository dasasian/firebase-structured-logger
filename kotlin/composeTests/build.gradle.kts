plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.plugin.compose")
}

/** `-PcomposeInTests=oldest` runs the tests on the oldest Compose the library takes. */
val isOldest = providers.gradleProperty("composeInTests").orNull == "oldest"

android {
    namespace = "com.dasasian.fsl.compose"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }
    defaultConfig {
        minSdk = 31
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    sourceSets {
        getByName("androidTest") {
            kotlin.directories.add(if (isOldest) "src/androidTestOldest/kotlin" else "src/androidTestNewest/kotlin")
        }
    }
    packaging {
        resources.excludes.add("META-INF/{AL2.0,LGPL2.1}")
    }
}

dependencies {
    androidTestImplementation(project(":firebase-structured-logger"))
    androidTestImplementation(project(":firebase-structured-logger-testing"))
    val compose = if (isOldest) "1.6.0" else "1.13.1"
    androidTestImplementation("androidx.compose.ui:ui:$compose")
    androidTestImplementation("androidx.compose.ui:ui-test-junit4:$compose")
    androidTestImplementation("androidx.compose.foundation:foundation:$compose")
    androidTestImplementation("androidx.compose.animation:animation:$compose")
    androidTestImplementation("androidx.compose.material3:material3:${if (isOldest) "1.2.0" else "1.4.0"}")
    androidTestImplementation("androidx.activity:activity-compose:${if (isOldest) "1.8.2" else "1.13.0"}")
    androidTestImplementation("androidx.navigation:navigation-compose:${if (isOldest) "2.7.6" else "2.10.2"}")
    if (!isOldest) androidTestImplementation("androidx.navigation3:navigation3-ui:1.2.2")
    androidTestImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.11.0")
    androidTestImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test:core:1.7.0")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.7.0")
}
