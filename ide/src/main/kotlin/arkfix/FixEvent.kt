package arkfix

import com.google.gson.JsonObject
import com.google.gson.JsonParser
import java.io.File

/** One stdout line of `node agent/fix.mjs`: an object per iteration, then one for the outcome. */
sealed interface FixEvent {
    /**
     * [accepted] means the checker, the guard rules and (once no checker errors remain) hvigor passed
     * it; [dir], relative to the lab, is then the verified copy of the app, holding every earlier fix too.
     */
    data class Iteration(
        val n: Int,
        val errorsBefore: Int,
        val errorsAfter: Int,
        val accepted: Boolean,
        val files: List<String>,
        val violations: List<String>,
        val dir: String?,
    ) : FixEvent

    /** Either [hap] (hvigor built the app) or [stopped] with the [errors] left. */
    data class Outcome(val ok: Boolean, val hap: String?, val stopped: String?, val errors: Int?) : FixEvent

    companion object {
        /** Null for a line that is not one of the CLI's JSON objects, such as a stack trace. */
        fun parse(line: String): FixEvent? {
            val o = runCatching { JsonParser.parseString(line) }.getOrNull()?.takeIf { it.isJsonObject }?.asJsonObject
                ?: return null
            return when {
                o.has("iteration") -> Iteration(
                    n = o["iteration"].asInt,
                    errorsBefore = o["errorsBefore"].asInt,
                    errorsAfter = o["errorsAfter"].asInt,
                    accepted = o["accepted"].asBoolean,
                    files = o.getAsJsonArray("files").map { it.asString },
                    violations = o.getAsJsonArray("violations").map { v ->
                        "${v.asJsonObject["rule"].asString}: ${v.asJsonObject["detail"].asString}"
                    },
                    dir = o.string("dir"),
                )
                o.has("ok") -> Outcome(o["ok"].asBoolean, o.string("hap"), o.string("stopped"), o["errors"]?.asInt)
                else -> null
            }
        }

        private fun JsonObject.string(key: String) = get(key)?.takeIf { it.isJsonPrimitive }?.asString
    }
}

/**
 * The iteration whose fix may be accepted or rejected: the run's last verified one, once the run has
 * ended. Each verified copy builds on the one before, so deciding an earlier one on its own would
 * undo a later fix or bring back one the user rejected.
 */
fun decidable(events: List<FixEvent?>): Int? =
    if (events.none { it is FixEvent.Outcome }) null
    else events.filterIsInstance<FixEvent.Iteration>().lastOrNull { it.accepted }?.n

/** The agent CLI run on [project]. As agent/fix.mjs documents, it fixes <project>/app when that exists, else <project>. */
class FixRun(val lab: File, val project: File) {
    val app: File = project.resolve("app").takeIf { it.isDirectory } ?: project

    fun command(model: String) = listOf("node", lab.resolve("agent/fix.mjs").path, project.path, "--model", model)
}
