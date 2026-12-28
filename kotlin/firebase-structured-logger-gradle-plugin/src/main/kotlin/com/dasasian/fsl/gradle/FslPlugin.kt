package com.dasasian.fsl.gradle

import com.android.build.api.artifact.SingleArtifact
import com.android.build.api.variant.ApplicationAndroidComponentsExtension
import com.android.build.api.variant.ApplicationVariant
import org.gradle.api.GradleException
import org.gradle.api.Plugin
import org.gradle.api.Project
import org.gradle.api.provider.Property

private const val ANDROID_APPLICATION = "com.android.application"

/** `fsl { bucket = "…" }`: where the R8 maps of the app's releases are uploaded. */
public abstract class FslExtension {
    /** The Storage bucket the receiver reads maps from. `FIREBASE_STORAGE_BUCKET` wins over it. */
    public abstract val bucket: Property<String>

    /** The folder in the bucket, `sourcemaps` unless the receiver was given another. */
    public abstract val prefix: Property<String>
}

/** The plugin `com.dasasian.fsl`: an app bundle of a build that R8 shortens uploads R8's map. */
public class FslPlugin : Plugin<Project> {
    override fun apply(project: Project) {
        val fsl = project.extensions.create("fsl", FslExtension::class.java)
        fsl.prefix.convention(DEFAULT_PREFIX)
        project.pluginManager.withPlugin(ANDROID_APPLICATION) { uploadTheMapsOfTheApp(project, fsl) }
        project.afterEvaluate {
            if (!it.pluginManager.hasPlugin(ANDROID_APPLICATION)) {
                throw GradleException("com.dasasian.fsl goes in the module of the app, which applies $ANDROID_APPLICATION.")
            }
        }
    }

    private fun uploadTheMapsOfTheApp(project: Project, fsl: FslExtension) {
        val android = project.extensions.getByType(ApplicationAndroidComponentsExtension::class.java)
        android.onVariants { variant ->
            if (variant.isMinifyEnabled || !variant.debuggable) {
                uploadWithTheBundle(project, fsl, variant)
                uploadWithTheApk(project, fsl, variant)
            }
        }
    }

    private fun uploadWithTheBundle(project: Project, fsl: FslExtension, variant: ApplicationVariant) {
        val upload = project.tasks.register("upload${capitalized(variant.name)}FslMap", FslBundleMapTask::class.java, variant.name)
        upload.configure {
            it.takeSettings(project, fsl, variant)
        }
        variant.artifacts.use(upload)
            .wiredWithFiles(FslBundleMapTask::bundle, FslBundleMapTask::bundleWithItsMapUploaded)
            .toTransform(SingleArtifact.BUNDLE)
    }

    private fun uploadWithTheApk(project: Project, fsl: FslExtension, variant: ApplicationVariant) {
        val name = capitalized(variant.name)
        val upload = project.tasks.register("upload${name}FslMapOfTheApk", FslApkMapTask::class.java, variant.name)
        upload.configure {
            it.takeSettings(project, fsl, variant)
            it.apkFolder.set(variant.artifacts.get(SingleArtifact.APK))
        }
        project.tasks.configureEach { if (it.name == "assemble$name") it.finalizedBy(upload) }
    }

    private fun capitalized(name: String): String = name.replaceFirstChar(Char::uppercaseChar)
}
