package arkfix

import com.intellij.diff.DiffContentFactory
import com.intellij.diff.DiffDialogHints
import com.intellij.diff.DiffManager
import com.intellij.diff.chains.SimpleDiffRequestChain
import com.intellij.diff.requests.SimpleDiffRequest
import com.intellij.execution.configurations.GeneralCommandLine
import com.intellij.openapi.Disposable
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.ModalityState
import com.intellij.openapi.command.WriteCommandAction
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileTypes.FileTypeManager
import com.intellij.openapi.project.DumbAware
import com.intellij.openapi.project.Project
import com.intellij.openapi.util.Disposer
import com.intellij.openapi.util.text.StringUtil
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.openapi.vfs.VfsUtil
import com.intellij.openapi.wm.ToolWindow
import com.intellij.openapi.wm.ToolWindowFactory
import com.intellij.ui.CollectionListModel
import com.intellij.ui.ColoredListCellRenderer
import com.intellij.ui.JBColor
import com.intellij.ui.SimpleTextAttributes
import com.intellij.ui.components.JBLabel
import com.intellij.ui.components.JBList
import com.intellij.ui.components.JBScrollPane
import com.intellij.ui.components.JBTextField
import com.intellij.ui.content.ContentFactory
import com.intellij.util.ui.JBUI
import java.awt.BorderLayout
import java.awt.FlowLayout
import java.io.File
import javax.swing.JButton
import javax.swing.JList
import javax.swing.JPanel

class ArkFixToolWindowFactory : ToolWindowFactory, DumbAware {
    override fun createToolWindowContent(project: Project, toolWindow: ToolWindow) {
        val panel = ArkFixPanel(project, toolWindow.disposable)
        toolWindow.contentManager.addContent(ContentFactory.getInstance().createContent(panel, null, false))
    }
}

private enum class Decision { APPLIED, REJECTED }

/**
 * One stdout line. [fix] holds a verified fix's file texts, read as its line arrives: the next run
 * empties out/agent. Only the [decidable] row takes a decision (see [arkfix.decidable]); an earlier
 * verified row is [includedIn] a later one.
 */
private class Row(val event: FixEvent?, val raw: String, val fix: Map<String, String>) {
    var decision: Decision? = null
    var decidable = false
    var includedIn: Int? = null
    val pending get() = decidable && decision == null
}

private class ArkFixPanel(private val project: Project, parent: Disposable) : JPanel(BorderLayout()) {
    private val lab = System.getenv("ARKFIX_LAB")?.let(::File)
    private val model = JBTextField("replay", 14)
    private val run = JButton("Fix project")
    private val status = JBLabel(if (lab == null) "Set ARKFIX_LAB to the ArkFix lab directory" else "Runs agent/fix.mjs on this project")
    private val rows = CollectionListModel<Row>()
    private val list = JBList(rows)
    private val accept = JButton("Accept fix")
    private val reject = JButton("Reject fix")
    private var fixRun: FixRun? = null
    @Volatile private var process: Process? = null

    init {
        Disposer.register(parent) { process?.destroyForcibly() }
        run.isEnabled = lab != null && project.basePath != null
        run.addActionListener {
            val p = process
            if (p != null) p.destroy() else withModel(::start)
        }
        list.cellRenderer = Renderer()
        list.addListSelectionListener {
            if (it.valueIsAdjusting) return@addListSelectionListener
            list.selectedValue?.takeIf { r -> r.fix.isNotEmpty() }?.let { r -> withModel { showDiff(r) } }
            updateButtons()
        }
        accept.addActionListener { list.selectedValue?.let { withModel { apply(it) } } }
        reject.addActionListener { list.selectedValue?.let { decide(it, Decision.REJECTED) } }
        status.border = JBUI.Borders.empty(4, 8)
        updateButtons()

        add(JPanel(FlowLayout(FlowLayout.LEFT)).apply { add(JBLabel("Model")); add(model); add(run) }, BorderLayout.NORTH)
        add(JBScrollPane(list), BorderLayout.CENTER)
        add(JPanel(BorderLayout()).apply {
            add(JPanel(FlowLayout(FlowLayout.LEFT)).apply { add(accept); add(reject) }, BorderLayout.NORTH)
            add(status, BorderLayout.SOUTH)
        }, BorderLayout.SOUTH)
    }

    private fun start() {
        FileDocumentManager.getInstance().saveAllDocuments() // the CLI reads the project from disk
        val runner = FixRun(lab!!, File(project.basePath!!)).also { fixRun = it }
        val command = GeneralCommandLine(runner.command(model.text.trim()))
            .withWorkingDirectory(runner.lab.toPath())
            .withParentEnvironmentType(GeneralCommandLine.ParentEnvironmentType.CONSOLE)
            .withRedirectErrorStream(true)
        val p = try {
            command.createProcess()
        } catch (e: Exception) {
            status.text = "Could not start the agent: ${e.message}"
            return
        }
        process = p
        rows.removeAll()
        run.text = "Stop"
        status.text = "Running the agent with ${model.text.trim()}…"
        ApplicationManager.getApplication().executeOnPooledThread {
            p.inputStream.bufferedReader().useLines { lines ->
                for (line in lines) {
                    val event = FixEvent.parse(line)
                    val fix = if (event is FixEvent.Iteration && event.accepted) {
                        event.files.associateWith { runner.lab.resolve(event.dir!!).resolve(it).readText() }
                    } else {
                        emptyMap()
                    }
                    ApplicationManager.getApplication().invokeLater { add(Row(event, line, fix)) }
                }
            }
            val code = p.waitFor()
            ApplicationManager.getApplication().invokeLater {
                process = null
                run.text = "Fix project"
                if (rows.items.none { it.event is FixEvent.Outcome }) status.text = "The agent exited with code $code"
            }
        }
    }

    /** Adds [row], then marks again which verified row is decidable and which later iteration includes each one. */
    private fun add(row: Row) {
        rows.add(row)
        val last = rows.items.mapNotNull { (it.event as? FixEvent.Iteration)?.takeIf { e -> e.accepted }?.n }.lastOrNull()
        val decided = decidable(rows.items.map { it.event })
        for (r in rows.items) {
            val n = (r.event as? FixEvent.Iteration)?.takeIf { it.accepted }?.n ?: continue
            r.decidable = n == decided
            r.includedIn = last?.takeIf { it > n }
        }
        when (val e = row.event) {
            is FixEvent.Outcome -> {
                status.text = if (e.ok) "hvigor built ${e.hap}" else "Stopped (${e.stopped}) with ${e.errors} errors left"
                rows.items.indexOfFirst { it.decidable }.takeIf { it >= 0 }?.let { list.selectedIndex = it }
            }
            else -> if (row.fix.isNotEmpty()) list.selectedIndex = rows.size - 1
        }
        list.repaint()
        updateButtons()
    }

    private fun showDiff(row: Row) {
        val e = row.event as FixEvent.Iteration
        val app = fixRun!!.app
        val factory = DiffContentFactory.getInstance()
        val requests = row.fix.map { (file, text) ->
            val current = LocalFileSystem.getInstance().refreshAndFindFileByIoFile(app.resolve(file))
            SimpleDiffRequest(
                "ArkFix iteration ${e.n}: $file",
                current?.let { factory.create(project, it) } ?: factory.createEmpty(),
                factory.create(project, text, current?.fileType ?: FileTypeManager.getInstance().getFileTypeByFileName(file)),
                "Project",
                "Verified fix, ${e.errorsBefore} → ${e.errorsAfter} errors",
            )
        }
        DiffManager.getInstance().showDiff(project, SimpleDiffRequestChain(requests), DiffDialogHints.DEFAULT)
    }

    /** Writes the verified texts into the project as one undoable command. */
    private fun apply(row: Row) {
        val app = fixRun!!.app
        val targets = row.fix.map { (file, text) ->
            Triple(app.resolve(file), LocalFileSystem.getInstance().refreshAndFindFileByIoFile(app.resolve(file)), text)
        }
        WriteCommandAction.runWriteCommandAction(project, "ArkFix: Apply Fix", null, {
            for ((path, current, text) in targets) {
                val normalized = StringUtil.convertLineSeparators(text)
                if (current != null) {
                    FileDocumentManager.getInstance().getDocument(current)!!.setText(normalized)
                } else {
                    val dir = VfsUtil.createDirectoryIfMissing(path.parent)!!
                    VfsUtil.saveText(dir.createChildData(this, path.name), normalized)
                }
            }
        })
        decide(row, Decision.APPLIED)
    }

    private fun decide(row: Row, decision: Decision) {
        row.decision = decision
        list.repaint()
        updateButtons()
    }

    private fun updateButtons() {
        val pending = list.selectedValue?.pending == true
        accept.isEnabled = pending
        reject.isEnabled = pending
    }
}

/**
 * Swing listeners run outside a write-safe context, so saving, writing documents and refreshing the
 * VFS there logs "Write-unsafe context!" (IntelliJ 2026.1). invokeLater with a modality other than
 * "any" runs the block write-safe, with the write-intent lock.
 */
private fun withModel(block: () -> Unit) =
    ApplicationManager.getApplication().invokeLater(Runnable(block), ModalityState.defaultModalityState())

private val GREEN = SimpleTextAttributes(SimpleTextAttributes.STYLE_BOLD, JBColor(0x2E7D32, 0x6BC46D))

private class Renderer : ColoredListCellRenderer<Row>() {
    override fun customizeCellRenderer(list: JList<out Row>, row: Row, index: Int, selected: Boolean, hasFocus: Boolean) {
        when (val e = row.event) {
            is FixEvent.Iteration -> {
                append("Iteration ${e.n}  ", SimpleTextAttributes.REGULAR_BOLD_ATTRIBUTES)
                append("${e.errorsBefore} → ${e.errorsAfter} errors  ")
                if (e.accepted) {
                    append("verified fix ", GREEN)
                    append(e.files.joinToString { it.substringAfterLast('/') }, SimpleTextAttributes.GRAYED_ATTRIBUTES)
                    append(
                        when {
                            row.decision == Decision.APPLIED -> "  applied"
                            row.decision == Decision.REJECTED -> "  rejected"
                            row.decidable -> "  accept or reject below"
                            row.includedIn != null -> "  included in iteration ${row.includedIn}"
                            else -> ""
                        },
                        SimpleTextAttributes.REGULAR_ITALIC_ATTRIBUTES,
                    )
                } else {
                    append("blocked: ${e.violations.joinToString("; ")}", SimpleTextAttributes.ERROR_ATTRIBUTES)
                }
            }
            is FixEvent.Outcome ->
                if (e.ok) append("Built ${e.hap?.substringAfterLast('/')}", GREEN)
                else append("Stopped (${e.stopped}), ${e.errors} errors left", SimpleTextAttributes.ERROR_ATTRIBUTES)
            null -> append(row.raw, SimpleTextAttributes.GRAYED_ATTRIBUTES)
        }
    }
}
