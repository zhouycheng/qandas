package qanda.backend.content

import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import qanda.backend.catalog.CatalogService
import qanda.backend.catalog.api.CatalogDirectory
import qanda.backend.platform.http.*
import java.util.UUID

enum class BankSort { NAME_ASC, NAME_DESC, COUNT_ASC, COUNT_DESC, STATUS_ASC, STATUS_DESC }

data class BankOrderItem(val id: UUID, val name: String, val textbook: String, val publicationStatus: String)
data class BankOrderView(val snapshot: UUID, val items: List<BankOrderItem>)
data class BankOrderInput(val expectedSnapshot: UUID, val ids: List<UUID>)
data class BankOrderResult(val id: UUID, val count: Int)

@Service
@Transactional
class SubjectBanks(
    private val sql: ContentQueries,
    private val directory: CatalogDirectory,
    private val catalog: CatalogService,
) {
    fun order(id: UUID): BankOrderView {
        directory.subject(id) ?: missing()
        val rows = sql.subjectBanks(id, false)
        return BankOrderView(snapshot(rows), rows.map { BankOrderItem(it.id!!, it.name, it.textbook, it.publicationStatus) })
    }

    fun reorder(id: UUID, input: BankOrderInput): BankOrderResult {
        directory.lockSubject(id) ?: missing()
        val rows = sql.subjectBanks(id, true)
        checkSnapshot(rows, input.expectedSnapshot)
        val ids = rows.map { it.id!! }
        if (input.ids.size != ids.size || input.ids.toSet() != ids.toSet()) {
            invalid("/ids", message = "请提交本课程的全部题库，每个题库只能出现一次")
        }
        if (ids != input.ids) sql.saveBankOrder(id, input.ids)
        return BankOrderResult(id, ids.size)
    }

    fun deleteSubject(id: UUID, expectedVersion: Long, expectedSnapshot: UUID?): MutationResult {
        // Bank creation, reordering and course deletion all lock the subject first.
        val result = catalog.deleteSubject(id, expectedVersion)
        val rows = sql.subjectBanks(id, true)
        if (rows.isNotEmpty() || expectedSnapshot != null) checkSnapshot(rows, expectedSnapshot)
        if (rows.isNotEmpty()) sql.deleteSubjectBanks(id)
        return result
    }

    private fun checkSnapshot(rows: List<QuestionBank>, expected: UUID?) {
        if (expected != snapshot(rows)) conflict("BANK_LIST_CHANGED", "课程下的题库已变化，请重新核对后再操作")
    }

    // Includes order and edits, so a deletion cannot silently include changed content.
    private fun snapshot(rows: List<QuestionBank>) = UUID.nameUUIDFromBytes(
        rows.joinToString("|") { "${it.id}:${it.version}:${it.contentVersion}" }.toByteArray()
    )
}
