import java.util.Properties

apply(plugin = "maven-publish")

val propertiesOfAllOfFsl = Properties().apply {
    buildscript.sourceFile!!.resolveSibling("gradle.properties").inputStream().use(::load)
}
group = "com.dasasian"
version = propertiesOfAllOfFsl.getProperty("fslVersion")

val folder = providers.gradleProperty("fslRepository").orNull
val site = "https://fsl.dasasian.com/"
val repositoryAddress = "github.com/dasasian/firebase-structured-logger"

val javadocJar = tasks.register<Jar>("javadocJar") {
    archiveClassifier.set("javadoc")
    from(resources.text.fromString("The docs are at $site and the doc comments are in the sources jar.\n")) {
        rename { "README.md" }
    }
}

configure<PublishingExtension> {
    repositories {
        maven {
            name = "folder"
            url = uri(folder?.let(::File) ?: layout.buildDirectory.dir("no-folder-given").get().asFile)
        }
    }
    publications.withType<MavenPublication>().matching { !it.name.endsWith("PluginMarkerMaven") }.configureEach {
        artifact(javadocJar)
    }
    publications.withType<MavenPublication>().configureEach {
        pom {
            name.set(artifactId)
            description.set(provider { project.description })
            url.set(site)
            licenses {
                license {
                    name.set("MIT License")
                    url.set("https://$repositoryAddress/blob/main/LICENSE")
                }
            }
            developers {
                developer {
                    id.set("dasasian")
                    name.set("Dasasian")
                    url.set("https://github.com/dasasian")
                }
            }
            scm {
                url.set("https://$repositoryAddress")
                connection.set("scm:git:https://$repositoryAddress.git")
                developerConnection.set("scm:git:ssh://git@$repositoryAddress.git")
            }
        }
    }
}

tasks.withType<PublishToMavenRepository>().configureEach {
    val isGiven = folder != null && File(folder).isAbsolute
    doFirst {
        if (!isGiven) throw GradleException("Name the folder to publish to with -PfslRepository=/an/absolute/path")
    }
}

pluginManager.withPlugin("com.android.library") {
    afterEvaluate {
        configure<PublishingExtension> {
            publications.create<MavenPublication>("release") { from(components["release"]) }
        }
    }
}
