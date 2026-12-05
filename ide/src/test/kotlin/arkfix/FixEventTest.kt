package arkfix

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files

// The lines are real agent/loop.mjs output, as `node agent/fix.mjs` prints it: corpus/type-error,
// and bench/results/2026-12-04.json (qwen3-coder-next, raw mode, model-version-5, trial 3).
class FixEventTest {
    @Test
    fun parsesAVerifiedIteration() {
        val line = """{"iteration":1,"errorsBefore":1,"errorsAfter":0,"accepted":true,"files":["entry/src/main/ets/pages/Index.ets"],"violations":[],"dir":"out/agent/type-error/iteration-1","ms":{"model":11,"check":2313,"build":17238}}"""
        assertEquals(
            FixEvent.Iteration(1, 1, 0, true, listOf("entry/src/main/ets/pages/Index.ets"), emptyList(), "out/agent/type-error/iteration-1"),
            FixEvent.parse(line),
        )
    }

    @Test
    fun parsesABlockedIterationWithItsGuardRules() {
        val line = """{"iteration":1,"errorsBefore":1,"errorsAfter":1,"accepted":false,"files":["build-profile.json5"],"violations":[{"rule":"edits-build-profile","file":"build-profile.json5","detail":"protected file"},{"rule":"lowers-compatible-sdk","file":"build-profile.json5","detail":"26.0.0 to 9"}],"ms":{"model":5732,"check":4899,"build":29981}}"""
        assertEquals(
            FixEvent.Iteration(1, 1, 1, false, listOf("build-profile.json5"), listOf("edits-build-profile: protected file", "lowers-compatible-sdk: 26.0.0 to 9"), null),
            FixEvent.parse(line),
        )
    }

    @Test
    fun parsesBothOutcomes() {
        val built = """{"ok":true,"gate":"hvigor","hap":"out/agent/type-error/iteration-1/entry/build/default/outputs/default/entry-default-unsigned.hap"}"""
        assertEquals(
            FixEvent.Outcome(true, "out/agent/type-error/iteration-1/entry/build/default/outputs/default/entry-default-unsigned.hap", null, null),
            FixEvent.parse(built),
        )
        assertEquals(FixEvent.Outcome(false, null, "no-progress", 2), FixEvent.parse("""{"ok":false,"stopped":"no-progress","errors":2}"""))
    }

    @Test
    fun leavesOtherOutputUnparsed() {
        assertNull(FixEvent.parse("Error: hvigor not found"))
        assertNull(FixEvent.parse("""["not", "an", "event"]"""))
    }

    @Test
    fun takesFixesIntoTheAppOfACorpusEntry() {
        val project = Files.createTempDirectory("type-error").toFile().also { it.resolve("app").mkdir() }
        assertEquals(project.resolve("app"), FixRun(File("/lab"), project).app)
    }

    // The plugin's command line against the real agent/fix.mjs. Without a recording for this project,
    // the CLI gets past its usage check and stops at the replay file it derives from the project's name.
    @Test
    fun fixMjsAcceptsThePluginsCommandLine() {
        val lab = File(System.getProperty("user.dir")).parentFile
        val project = Files.createTempDirectory("no-replay").toFile().also { it.resolve("app").mkdir() }
        val p = ProcessBuilder(FixRun(lab, project).command("replay")).directory(lab).redirectErrorStream(true).start()
        val output = p.inputStream.bufferedReader().readText()
        p.waitFor()
        assertTrue(output, output.contains(lab.resolve("agent/replays/${project.name}.json").path))
    }

    // corpus/multi-file fixed in two iterations that both edit Index.ets (the loop's output, with
    // dir relative to the lab as fix.mjs prints it). Iteration 2's copy already holds iteration 1's fix.
    private val twoSteps = listOf(
        """{"iteration":1,"errorsBefore":3,"errorsAfter":2,"accepted":true,"files":["entry/src/main/ets/pages/Index.ets"],"violations":[],"dir":"out/repro-1/iteration-1","ms":{"model":0,"check":2460}}""",
        """{"iteration":2,"errorsBefore":2,"errorsAfter":0,"accepted":true,"files":["entry/src/main/ets/model/Item.ets","entry/src/main/ets/pages/Index.ets"],"violations":[],"dir":"out/repro-1/iteration-2","ms":{"model":0,"check":2550,"build":32403}}""",
        """{"ok":true,"gate":"hvigor","hap":"out/repro-1/iteration-2/entry/build/default/outputs/default/entry-default-unsigned.hap"}""",
    ).map(FixEvent::parse)

    @Test
    fun onlyTheLastVerifiedIterationIsDecidedAndOnlyOnceTheRunEnds() {
        assertNull(decidable(twoSteps.take(1)))
        assertNull(decidable(twoSteps.take(2)))
        assertEquals(2, decidable(twoSteps))
    }

    @Test
    fun aRejectedLastIterationLeavesTheLastVerifiedOneDecided() {
        val rejected = FixEvent.parse("""{"iteration":3,"errorsBefore":2,"errorsAfter":2,"accepted":false,"files":[],"violations":[{"rule":"empty-diff","detail":"no unified diff found"}],"ms":{"model":5}}""")
        val stopped = FixEvent.parse("""{"ok":false,"stopped":"no-progress","errors":2}""")
        assertEquals(1, decidable(listOf(twoSteps[0], rejected, stopped)))
    }
}
