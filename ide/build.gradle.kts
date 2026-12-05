import org.jetbrains.intellij.platform.gradle.IntelliJPlatformType
import org.jetbrains.intellij.platform.gradle.TestFrameworkType

plugins {
    id("org.jetbrains.kotlin.jvm") version "2.3.20" // the stdlib IntelliJ 2026.1 bundles
    id("org.jetbrains.intellij.platform") version "2.20.1"
}

group = "arkfix"
version = "0.1.0"

repositories {
    mavenCentral()
    intellijPlatform { defaultRepositories() }
}

dependencies {
    intellijPlatform {
        // DevEco Studio 26.0.0's platform; docs/findings.md has the source.
        create(IntelliJPlatformType.IntellijIdeaCommunity, "2026.1.1") { useInstaller = false }
        testFramework(TestFrameworkType.Platform)
    }
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.opentest4j:opentest4j:1.3.0")
}

kotlin { jvmToolchain(21) }

intellijPlatform {
    pluginConfiguration {
        ideaVersion {
            sinceBuild = "261"
            untilBuild = provider { null }
        }
    }
    buildSearchableOptions = false
}

val lab = layout.projectDirectory.asFile.parentFile

tasks.runIde {
    // Opens the type-error corpus app; the tool window finds the agent CLI through ARKFIX_LAB.
    args(lab.resolve("corpus/type-error").path)
    environment("ARKFIX_LAB", lab.path)
    // The sandbox opens straight to the project: no agreement, data-sharing, trust or tips dialogs.
    systemProperty("jb.privacy.policy.text", "<!--999.999-->")
    systemProperty("jb.consents.confirmation.enabled", "false")
    systemProperty("idea.trust.all.projects", "true")
    systemProperty("ide.show.tips.on.startup.default.value", "false")
    // The IDE's Maven zip drops fsnotifier's executable bit; without it the IDE warns that file sync is slow.
    val fsnotifiers = fileTree(intellijPlatform.platformPath.resolve("bin")) { include("**/fsnotifier") }
    doFirst { fsnotifiers.forEach { it.setExecutable(true) } }
}
