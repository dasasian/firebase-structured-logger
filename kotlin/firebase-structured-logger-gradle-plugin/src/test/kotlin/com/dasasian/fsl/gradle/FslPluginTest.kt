package com.dasasian.fsl.gradle

import java.io.File
import org.gradle.testkit.runner.BuildResult
import org.gradle.testkit.runner.GradleRunner
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.ClassRule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private const val NEWEST_ANDROID_PLUGIN = "9.5.3"
private const val OLDEST_ANDROID_PLUGIN_THIS_GRADLE_RUNS = "9.0.0"
private const val UPLOADED = "fsl: uploaded the map of release: 256 pieces"

private val FAKE_GCLOUD = """
    #!/bin/sh
    if [ -n "${'$'}FAKE_GCLOUD_SAYS" ]; then echo "ERROR: ${'$'}FAKE_GCLOUD_SAYS" >&2; exit 1; fi
    echo "${'$'}@" >> "${'$'}FAKE_BUCKET/commands"
    echo "${'$'}CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE" >> "${'$'}FAKE_BUCKET/keys"
    for argument; do case "${'$'}argument" in gs://*|--*|storage|cp) ;; *) tree="${'$'}argument";; esac; done
    until mkdir "${'$'}FAKE_BUCKET/.copying" 2>/dev/null; do sleep 0.05; done
    cp -R "${'$'}tree" "${'$'}FAKE_BUCKET/"
    copied=${'$'}?
    rmdir "${'$'}FAKE_BUCKET/.copying"
    exit ${'$'}copied
""".trimIndent() + "\n"

class FslPluginTest {
    companion object {
        @get:ClassRule
        @JvmStatic
        val temporary = TemporaryFolder()
    }

    private val project by lazy { File(temporary.root, "shop") }
    private val bucket by lazy { File(temporary.root, "bucket") }
    private val gcloud by lazy { File(temporary.root, "gcloud") }

    @Before
    fun `write the app`() {
        bucket.deleteRecursively()
        bucket.mkdirs()
        gcloud.writeText(FAKE_GCLOUD)
        gcloud.setExecutable(true)
        write(
            "settings.gradle.kts",
            """
            pluginManagement {
                includeBuild("${System.getProperty("fsl.plugin")}")
                repositories { google(); mavenCentral(); gradlePluginPortal() }
            }
            dependencyResolutionManagement { repositories { google(); mavenCentral() } }
            include(":app")
            """,
        )
        write(
            "gradle.properties",
            """
            android.useAndroidX=true
            android.builder.sdkDownload=false
            org.gradle.configuration-cache=true
            org.gradle.vfs.watch=false
            org.gradle.jvmargs=-Xmx2g -XX:MaxMetaspaceSize=1g
            """,
        )
        write(
            "app/src/main/AndroidManifest.xml",
            """
            <manifest xmlns:android="http://schemas.android.com/apk/res/android">
                <application><activity android:name=".Checkout" android:exported="false"/></application>
            </manifest>
            """,
        )
        write(
            "app/src/main/java/example/shop/Checkout.java",
            """
            package example.shop;

            public class Checkout extends android.app.Activity {
                @Override
                protected void onCreate(android.os.Bundle saved) {
                    super.onCreate(saved);
                    pay(getIntent().getIntExtra("cents", 0));
                }

                private void pay(int cents) {
                    if (cents < 0) throw new IllegalStateException("cents " + cents);
                }
            }
            """,
        )
        write("app/rules.pro", "")
        writeApp()
    }

    private fun write(path: String, text: String) {
        File(project, path).apply { parentFile.mkdirs() }.writeText(text.trimIndent() + "\n")
    }

    private fun writeApp(
        androidPlugin: String = NEWEST_ANDROID_PLUGIN,
        shortened: Boolean = true,
        android: String = "",
        fsl: String = """fsl { bucket = "example-bucket" }""",
    ) {
        write(
            "app/build.gradle.kts",
            """
            plugins {
                id("com.android.application") version "$androidPlugin"
                id("com.dasasian.fsl")
            }

            android {
                namespace = "example.shop"
                compileSdk { version = release(37) { minorApiLevel = 0 } }
                buildToolsVersion = "36.0.0"
                defaultConfig { minSdk = 31; targetSdk = 35; versionCode = 1 }
                compileOptions {
                    sourceCompatibility = JavaVersion.VERSION_1_8
                    targetCompatibility = JavaVersion.VERSION_1_8
                }
                buildTypes {
                    release {
                        isMinifyEnabled = $shortened
                        proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "rules.pro")
                    }
                }
                $android
            }

            $fsl
            """,
        )
    }

    private fun runner(tasks: Array<out String>, environment: Map<String, String>): GradleRunner {
        val ofThisMachine = System.getenv().filterKeys {
            !it.startsWith("FSL_") && !it.startsWith("FIREBASE_") && it != "GOOGLE_APPLICATION_CREDENTIALS"
        }
        val ofTheTest = mapOf("FSL_GCLOUD" to gcloud.path, "FAKE_BUCKET" to bucket.path)
        return GradleRunner.create()
            .withProjectDir(project)
            .withTestKitDir(File(System.getProperty("fsl.gradleUserHome")))
            .withEnvironment(ofThisMachine + ofTheTest + environment)
            .withArguments(*tasks)
    }

    private fun build(vararg tasks: String, environment: Map<String, String> = emptyMap()): BuildResult =
        runner(tasks, environment).build()

    private fun failedBuild(vararg tasks: String, environment: Map<String, String> = emptyMap()): String =
        runner(tasks, environment).buildAndFail().output

    private fun uploads(): List<String> = File(bucket, "commands").takeIf { it.isFile }?.readLines().orEmpty()

    private fun piecesUploaded(): List<File> =
        File(bucket, "sourcemaps").walk().filter { it.name.endsWith(".map") }.toList()

    private val bundle by lazy { File(project, "app/build/outputs/bundle/release/app-release.aab") }

    @Test
    fun `a bundle of a release uploads its map in every build`() {
        val first = build(":app:bundleRelease")

        assertTrue(first.output, UPLOADED in first.output)
        assertTrue(bundle.isFile)
        assertEquals(PIECES, piecesUploaded().size)
        assertTrue(uploads().single().endsWith("maps/sourcemaps gs://example-bucket/"))
        val id = piecesUploaded().first().parentFile.name
        assertTrue(id, Regex("[0-9a-f]{64}").matches(id))

        val second = build(":app:bundleRelease")

        assertTrue(second.output, "Reusing configuration cache" in second.output)
        assertTrue(second.output, UPLOADED in second.output)
        assertEquals(2, uploads().size)
    }

    @Test
    fun `an APK uploads nothing unless it is asked to`() {
        val release = build(":app:assembleRelease")

        assertTrue(release.output, "the APK of release uploads no map" in release.output)
        assertEquals(emptyList<String>(), uploads())

        val asked = build(":app:assembleRelease", environment = mapOf("FSL_UPLOAD_MAPS" to "on"))

        assertTrue(asked.output, UPLOADED in asked.output)
        assertEquals(1, uploads().size)
    }

    @Test
    fun `the upload setting is on or off and nothing else`() {
        val off = build(":app:bundleRelease", environment = mapOf("FSL_UPLOAD_MAPS" to "off"))

        assertTrue(off.output, "FSL_UPLOAD_MAPS=off, so the map of release was not uploaded" in off.output)
        assertTrue(bundle.isFile)
        assertEquals(emptyList<String>(), uploads())

        val wrong = failedBuild(":app:bundleRelease", environment = mapOf("FSL_UPLOAD_MAPS" to "yes"))

        assertTrue(wrong, "FSL_UPLOAD_MAPS is \"yes\". Set it to on or off" in wrong)
    }

    @Test
    fun `a map that cannot be uploaded stops the build and says the fix`() {
        bundle.delete()

        val refused = failedBuild(":app:bundleRelease", environment = mapOf("FAKE_GCLOUD_SAYS" to "HTTPError 403: no"))

        assertTrue(refused, "Give the role roles/storage.objectUser on the bucket" in refused)
        assertFalse(bundle.isFile)

        val missing = failedBuild(":app:bundleRelease", environment = mapOf("FSL_GCLOUD" to "/nowhere/gcloud"))

        assertTrue(missing, "FSL_GCLOUD names /nowhere/gcloud, which is not a program" in missing)
    }

    @Test
    fun `a key file that is named is the sign-in of the upload`() {
        val key = temporary.newFile("key.json")

        build(":app:bundleRelease", environment = mapOf("GOOGLE_APPLICATION_CREDENTIALS" to key.path))

        assertEquals(listOf(key.path), File(bucket, "keys").readLines())

        val wrong = failedBuild(
            ":app:bundleRelease",
            environment = mapOf("GOOGLE_APPLICATION_CREDENTIALS" to "/nowhere/key.json"),
        )

        assertTrue(wrong, "GOOGLE_APPLICATION_CREDENTIALS names /nowhere/key.json, which is not a file" in wrong)
    }

    @Test
    fun `the bucket of the environment wins, and with none the build stops`() {
        writeApp(fsl = "")

        val none = failedBuild(":app:bundleRelease")

        assertTrue(none, "no bucket to upload the map to" in none)

        build(":app:bundleRelease", environment = mapOf("FIREBASE_STORAGE_BUCKET" to "gs://other-bucket"))

        assertTrue(uploads().single().endsWith(" gs://other-bucket/"))
    }

    @Test
    fun `each variant uploads its own map, to its own bucket where one is named`() {
        writeApp(
            android = """
                flavorDimensions += "stage"
                productFlavors {
                    create("staging") { dimension = "stage" }
                    create("production") { dimension = "stage" }
                }
            """,
            fsl = """
                fsl { bucket = "example-bucket"; prefix = "maps/android" }
                tasks.withType<com.dasasian.fsl.gradle.FslMapTask>().configureEach {
                    if (variantName == "stagingRelease") bucket.set("staging-bucket")
                }
            """,
        )

        build(":app:bundleStagingRelease", ":app:bundleProductionRelease")

        assertEquals(
            listOf("maps gs://example-bucket/", "maps gs://staging-bucket/"),
            uploads().map { it.substringAfter("/maps/") }.sorted(),
        )
        assertTrue(File(bucket, "maps/android").walk().any { it.name == "0.map" })
    }

    @Test
    fun `a release that R8 does not shorten has no map, and a debug build no upload at all`() {
        writeApp(shortened = false)

        val release = build(":app:bundleRelease")

        assertTrue(release.output, "R8 does not shorten release, so there is no map to upload" in release.output)
        assertTrue(bundle.isFile)

        val debug = build(":app:bundleDebug", ":app:assembleDebug")

        assertFalse(debug.output, "fsl:" in debug.output)
        assertEquals(emptyList<String>(), uploads())
    }

    @Test
    fun `a build whose stacks would not name it stops`() {
        write("app/rules.pro", "-renamesourcefileattribute SourceFile\n-keepattributes SourceFile,LineNumberTable")

        val renamed = failedBuild(":app:bundleRelease")

        assertTrue(renamed, "Remove -renamesourcefileattribute from the R8 rules" in renamed)
        assertEquals(emptyList<String>(), uploads())
    }

    @Test
    fun `the build file blocks of the guide configure an app`() {
        val guide = File(System.getProperty("fsl.repository"), "kotlin/CAPABILITIES.md").readText()
        val blocks = guide.split("\n```kts\n").drop(1).map { it.substringBefore("\n```") }
        val (ofThePlugins, others) = blocks.partition { it.startsWith("plugins {") }
        val application = "id(\"com.android.application\")"
        val plugins = ofThePlugins.single().replace(application, "$application version \"$NEWEST_ANDROID_PLUGIN\"")
        val android = """
            android {
                namespace = "example.shop"
                compileSdk { version = release(37) { minorApiLevel = 0 } }
                buildToolsVersion = "36.0.0"
                defaultConfig { minSdk = 31; targetSdk = 35; versionCode = 1 }
            }
        """.trimIndent()
        File(project, "app/build.gradle.kts").writeText((listOf(plugins, android) + others).joinToString("\n\n"))

        assertTrue(others.size >= 4)
        build(":app:help")
    }

    @Test
    fun `the oldest Android plugin that this Gradle runs uploads too`() {
        writeApp(androidPlugin = OLDEST_ANDROID_PLUGIN_THIS_GRADLE_RUNS)

        val built = build(":app:bundleRelease")

        assertTrue(built.output, UPLOADED in built.output)
        assertEquals(PIECES, piecesUploaded().size)
    }
}
