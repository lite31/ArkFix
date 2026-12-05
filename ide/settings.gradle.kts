rootProject.name = "arkfix-ide"

// Build with the JDK 21 under $ARKFIX_TOOLS (see ../tools.mjs), not whatever java is on PATH.
// A relative ARKFIX_TOOLS is read from the lab directory, like the lab's own scripts.
val tools = settingsDir.parentFile.resolve(System.getenv("ARKFIX_TOOLS") ?: "${System.getProperty("user.home")}/arkfix-tools").canonicalFile
val jvm = File(System.getProperty("java.home")).canonicalFile
require(jvm.startsWith(tools.resolve("jdk")) && JavaVersion.current() == JavaVersion.VERSION_21) {
    "Gradle runs on $jvm (Java ${JavaVersion.current()}). " +
        "Set JAVA_HOME to the JDK 21 under ${tools.resolve("jdk")}, e.g. its jdk-21*/Contents/Home."
}
