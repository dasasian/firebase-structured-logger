package com.dasasian.fsl.gradle

import com.android.build.api.artifact.SingleArtifact
import com.android.build.api.variant.ApplicationVariant
import java.io.File
import java.util.zip.ZipFile
import javax.inject.Inject
import org.gradle.api.DefaultTask
import org.gradle.api.GradleException
import org.gradle.api.Project
import org.gradle.api.file.DirectoryProperty
import org.gradle.api.file.RegularFileProperty
import org.gradle.api.provider.Property
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.InputDirectory
import org.gradle.api.tasks.InputFile
import org.gradle.api.tasks.Internal
import org.gradle.api.tasks.Optional
import org.gradle.api.tasks.OutputFile
import org.gradle.api.tasks.PathSensitive
import org.gradle.api.tasks.PathSensitivity
import org.gradle.api.tasks.TaskAction
import org.gradle.work.DisableCachingByDefault

internal const val DEFAULT_PREFIX = "sourcemaps"
private const val UPLOAD_SETTING = "FSL_UPLOAD_MAPS"
private const val BUCKET_VARIABLE = "FIREBASE_STORAGE_BUCKET"
private val DEX_IN_A_BUNDLE = Regex("[^/]+/dex/[^/]+\\.dex")
private val DEX_IN_AN_APK = Regex("classes[0-9]*\\.dex")

private enum class Upload { ON, OFF, AS_THE_BUILD_SAYS }

/**
 * A task that uploads the R8 map of one variant. It runs in every build that makes the bundle or the
 * APK, also one in which nothing else runs, so the bucket has the map of what comes out.
 */
@DisableCachingByDefault(because = "the upload has to happen in every build")
public abstract class FslMapTask(
    /** The variant, such as `stagingRelease`. */
    @get:Internal
    public val variantName: String,
) : DefaultTask() {
    /** The bucket of this variant; `fsl { bucket }` unless it is set here. */
    @get:Input
    @get:Optional
    public abstract val bucket: Property<String>

    /** The folder in the bucket. */
    @get:Input
    public abstract val prefix: Property<String>

    @get:InputFile
    @get:Optional
    @get:PathSensitive(PathSensitivity.NONE)
    public abstract val mapping: RegularFileProperty

    @get:Input
    @get:Optional
    public abstract val uploadSetting: Property<String>

    @get:Input
    @get:Optional
    public abstract val bucketOfTheEnvironment: Property<String>

    init {
        outputs.upToDateWhen { false }
    }

    internal fun takeSettings(project: Project, fsl: FslExtension, variant: ApplicationVariant) {
        bucket.convention(fsl.bucket)
        prefix.convention(fsl.prefix)
        uploadSetting.set(project.providers.environmentVariable(UPLOAD_SETTING))
        bucketOfTheEnvironment.set(project.providers.environmentVariable(BUCKET_VARIABLE))
        if (variant.isMinifyEnabled) mapping.set(variant.artifacts.get(SingleArtifact.OBFUSCATION_MAPPING_FILE))
    }

    private fun setting(): Upload = when (val said = uploadSetting.orNull.orEmpty()) {
        "" -> Upload.AS_THE_BUILD_SAYS
        "on" -> Upload.ON
        "off" -> Upload.OFF
        else -> throw GradleException("$UPLOAD_SETTING is \"$said\". Set it to on or off, or leave it unset.")
    }

    internal fun uploadForABundle(bundle: File) {
        if (setting() == Upload.OFF) {
            logger.lifecycle("fsl: $UPLOAD_SETTING=off, so the map of $variantName was not uploaded.")
            return
        }
        uploadTheMap(listOf(bundle), DEX_IN_A_BUNDLE)
    }

    internal fun uploadForApks(apks: List<File>) {
        if (setting() == Upload.ON) {
            uploadTheMap(apks, DEX_IN_AN_APK)
            return
        }
        logger.lifecycle(
            "fsl: the APK of $variantName uploads no map, only an app bundle does. " +
                "$UPLOAD_SETTING=on uploads it.",
        )
    }

    private fun uploadTheMap(builds: List<File>, dexEntries: Regex) {
        val map = mapping.orNull?.asFile?.takeIf { it.isFile }
        if (map == null) {
            logger.lifecycle("fsl: R8 does not shorten $variantName, so there is no map to upload.")
            return
        }
        val id = mapId(map) ?: throw GradleException(
            "fsl: the R8 mapping of $variantName has no id of 64 characters, so no stack could be matched " +
                "to it. R8 8.12 or later writes one, which Android Gradle plugin 8.12 brings. " +
                "Set $UPLOAD_SETTING=off to build without maps.",
        )
        if (builds.none { namesItsBuild(it, dexEntries, id) }) {
            throw GradleException(
                "fsl: the stacks of $variantName would not name their build, so its map could never be " +
                    "found. Remove -renamesourcefileattribute from the R8 rules of the app, or set " +
                    "$UPLOAD_SETTING=off to build without maps.",
            )
        }
        val target = bucketName()
        val folder = prefix.get().trim('/').ifEmpty { DEFAULT_PREFIX }
        val tree = File(temporaryDir, "maps")
        tree.deleteRecursively()
        val bytes = writeMapPieces(map, File(tree, "$folder/$id"))
        Gcloud.find(System.getenv()).upload(File(tree, folder.substringBefore('/')), target, temporaryDir)
        tree.deleteRecursively()
        logger.lifecycle(
            "fsl: uploaded the map of $variantName: $PIECES pieces, ${"%.1f".format(bytes / 1e6)} MB, " +
                "to gs://$target/$folder/$id/",
        )
    }

    private fun bucketName(): String {
        val named = bucketOfTheEnvironment.orNull?.takeIf { it.isNotEmpty() } ?: bucket.orNull.orEmpty()
        return named.removePrefix("gs://").trim('/').ifEmpty {
            throw GradleException(
                "fsl: no bucket to upload the map to. Name it with fsl { bucket = \"…\" } in the build file of " +
                    "the app, or set $BUCKET_VARIABLE. Set $UPLOAD_SETTING=off to build without maps.",
            )
        }
    }

    private fun namesItsBuild(build: File, dexEntries: Regex, id: String): Boolean = ZipFile(build).use { zip ->
        val name = "r8-map-id-$id"
        zip.entries().asSequence()
            .filter { dexEntries.matches(it.name) }
            .any { entry -> zip.getInputStream(entry).use { String(it.readBytes(), Charsets.ISO_8859_1) }.contains(name) }
    }
}

/** Passes an app bundle on once its map is uploaded, so no bundle comes out whose map is not there. */
@DisableCachingByDefault(because = "the upload has to happen in every build")
public abstract class FslBundleMapTask @Inject constructor(variantName: String) : FslMapTask(variantName) {
    @get:InputFile
    @get:PathSensitive(PathSensitivity.NONE)
    public abstract val bundle: RegularFileProperty

    @get:OutputFile
    public abstract val bundleWithItsMapUploaded: RegularFileProperty

    @TaskAction
    public fun upload() {
        val built = bundle.get().asFile
        uploadForABundle(built)
        built.copyTo(bundleWithItsMapUploaded.get().asFile, overwrite = true)
    }
}

/** Uploads the map of an APK when `FSL_UPLOAD_MAPS=on` asks for it, and else says that it did not. */
@DisableCachingByDefault(because = "the upload has to happen in every build")
public abstract class FslApkMapTask @Inject constructor(variantName: String) : FslMapTask(variantName) {
    @get:InputDirectory
    @get:PathSensitive(PathSensitivity.RELATIVE)
    public abstract val apkFolder: DirectoryProperty

    @TaskAction
    public fun upload() {
        uploadForApks(apkFolder.get().asFile.walk().filter { it.name.endsWith(".apk") }.toList())
    }
}
