package qanda.backend

import com.fasterxml.jackson.databind.JsonNode
import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test
import java.util.UUID

class SubjectWorkbenchPostgresTest : PostgresFixture() {
    private fun addBank(subject: UUID, name: String) =
        id(call("POST", "/admin/question-banks", mapOf("subjectId" to subject, "name" to name)))

    private fun ids(view: JsonNode) = view["items"].map { id(it) }
    private fun order(view: JsonNode, ids: List<UUID>) =
        mapOf("expectedSnapshot" to view["snapshot"].asText(), "ids" to ids)

    @Test fun `课内排序跨页保存且不改变题库内容或学生可见范围`() {
        val f = fixture()
        val student = student()
        val published = addBank(f.subject, "A")
        call("POST", "/admin/questions", question(published, "TRUE_FALSE"))
        call("PUT", "/admin/question-banks/$published/publication", mapOf("expectedVersion" to 2, "status" to "PUBLISHED"))
        val drafts = (1..20).map { addBank(f.subject, "B" + it.toString().padStart(2, '0')) }
        val url = "/admin/subjects/${f.subject}/bank-order"
        val public = "/question-banks?subjectId=${f.subject}"
        val list = "/admin$public"
        val current = call("GET", url)
        assertEquals(22, ids(current).size)
        assertEquals(ids(current), ids(call("GET", list)) + ids(call("GET", "$list&page=2")))
        val original = call("GET", "/admin/question-banks/${f.bank}")
        val target = listOf(f.bank) + drafts + published
        val key = UUID.randomUUID()
        val saved = call("PUT", url, order(current, target), key = key)
        assertEquals(saved, call("PUT", url, order(current, target), key = key))
        assertEquals(original, call("GET", "/admin/question-banks/${f.bank}"))
        assertEquals(target, ids(call("GET", url)))
        assertEquals(target, ids(call("GET", list)) + ids(call("GET", "$list&page=2")))
        assertEquals(drafts, ids(call("GET", "$list&quality=empty")))
        assertEquals(listOf(f.bank, published), ids(call("GET", public, token = null)))
        assertEquals(listOf(published), ids(call("GET", "$public&pageSize=1&page=2", token = student.token)))
        assertEquals(listOf(published) + drafts.take(19), ids(call("GET", "$list&sort=NAME_ASC")))
        assertEquals(listOf(drafts.last(), f.bank), ids(call("GET", "$list&sort=NAME_ASC&page=2")))
        assertEquals(listOf(f.bank, drafts.last()), ids(call("GET", "$list&sort=NAME_DESC&pageSize=2")))
        assertEquals(listOf(published, f.bank), ids(call("GET", "$list&sort=COUNT_ASC&page=2")))
        assertEquals(listOf(f.bank, published), ids(call("GET", "$list&sort=COUNT_DESC&pageSize=2")))
        assertEquals(drafts, ids(call("GET", "$list&sort=STATUS_ASC")))
        assertEquals(listOf(f.bank, published), ids(call("GET", "$list&sort=STATUS_DESC&pageSize=2")))
        assertEquals(drafts.reversed(), ids(call("GET", "$list&publicationStatus=DRAFT&sort=NAME_DESC")))
        assertEquals(target, ids(call("GET", url)))
        assertEquals(listOf(f.bank, published), ids(call("GET", public, token = null)))
        call("GET", "$list&sort=UNKNOWN", status = 400)

        val extra = addBank(f.subject, "新增")
        call("PUT", "/admin/question-banks/$published", mapOf("subjectId" to f.subject, "name" to "改名", "expectedVersion" to 3))
        assertEquals(target + extra, ids(call("GET", url)))
        call("DELETE", "/admin/question-banks/${drafts.first()}?expectedVersion=1")
        assertEquals(target - drafts.first() + extra, ids(call("GET", url)))
    }

    @Test fun `推荐列表保留课内手动顺序并跳过草稿`() {
        val f = fixture()
        val user = student()
        fun recommended(): List<UUID> {
            val courses = call("GET", "/me/recommendations", token = user.token)["items"]
            return courses.single { id(it["subject"]) == f.subject }["banks"].map { id(it["bank"]) }
        }
        call("PUT", "/admin/subjects/${f.subject}", mapOf("name" to "000-${f.subject}", "expectedVersion" to 1))
        val second = addBank(f.subject, "补充题库")
        call("POST", "/admin/questions", question(second, "TRUE_FALSE"))
        call("PUT", "/admin/question-banks/$second/publication", mapOf("expectedVersion" to 2, "status" to "PUBLISHED"))
        val draft = addBank(f.subject, "B")
        val url = "/admin/subjects/${f.subject}/bank-order"
        assertEquals(listOf(second, f.bank), recommended())
        call("PUT", url, order(call("GET", url), listOf(f.bank, draft, second)))
        assertEquals(listOf(f.bank, second), recommended())
    }

    @Test fun `整科顺序练习按题库和章节排列且调序不改变已发放的试卷`() {
        val f = fixture()
        val user = student()
        val bank = addBank(f.subject, "分章题库")
        fun addQuestion(position: Int): UUID {
            val chapter = id(call("POST", "/admin/question-banks/$bank/chapters",
                mapOf("name" to "章节$position", "sortOrder" to position)))
            return id(call("POST", "/admin/questions", question(bank, "TRUE_FALSE") + ("chapterId" to chapter)))
        }
        val later = addQuestion(5)
        val earlier = addQuestion(1)
        val version = call("GET", "/admin/question-banks/$bank")["version"].asLong()
        call("PUT", "/admin/question-banks/$bank/publication", mapOf("expectedVersion" to version, "status" to "PUBLISHED"))
        val url = "/admin/subjects/${f.subject}/bank-order"
        val scope = mapOf("questionBankId" to f.bank, "questionBankIds" to listOf(bank, f.bank), "order" to "SEQUENTIAL")
        fun preview() = call("POST", "/practice/scope-preview", scope, user.token)
        fun selected(view: JsonNode) = view["selectedQuestionIds"].map { UUID.fromString(it.asText()) }
        call("PUT", url, order(call("GET", url), listOf(f.bank, bank)))
        val before = preview()
        assertEquals(f.questions + listOf(earlier, later), selected(before))
        val session = call("POST", "/practice/sessions", mapOf("scope" to scope,
            "expectedContentVersion" to before["contentVersion"], "expectedContentVersions" to before["contentVersions"],
            "deviceId" to UUID.randomUUID(), "mode" to "order"), user.token)
        call("PUT", url, order(call("GET", url), listOf(bank, f.bank)))
        assertEquals(listOf(earlier, later) + f.questions, selected(preview()))
        val restored = call("GET", "/practice/sessions/${id(session)}", token = user.token)
        assertEquals(selected(before), restored["items"].map { id(it["question"]) })
    }

    @Test fun `全部题目分页前按章节排序且展开阅读题后与顺序练习一致`() {
        val f = fixture() // Four unassigned questions were created first.
        val path = "/admin/question-banks/${f.bank}"
        fun chapter(position: Int) = id(call("POST", "$path/chapters", mapOf("name" to "章节$position", "sortOrder" to position)))
        fun add(chapter: UUID) = id(call("POST", "/admin/questions", question(f.bank, "TRUE_FALSE") + ("chapterId" to chapter)))
        val later = chapter(8)
        val earlier = chapter(2)
        val last = add(later)
        val first = add(earlier)
        val children = listOf("甲", "乙").map { mapOf("type" to "TRUE_FALSE", "stem" to it, "correctValue" to true, "explanation" to "解析") }
        val group = id(call("POST", "/admin/questions", mapOf("questionBankId" to f.bank, "chapterId" to earlier,
            "type" to "READING", "stem" to "阅读题", "passage" to "阅读材料", "subQuestions" to children)))
        val second = add(earlier)
        val pages = (1..4).flatMap { page -> call("GET", "$path/questions?page=$page&pageSize=2")["items"].toList() }
        assertEquals(listOf(first, group, second, last) + f.questions, pages.map { id(it) })
        assertEquals(listOf("甲", "乙"), pages[1]["subQuestions"].map { it["stem"].asText() })
        assertEquals(listOf(first, group, second), ids(call("GET", "$path/questions?chapterId=$earlier")))
        assertEquals(f.questions, ids(call("GET", "$path/questions?unassigned=true")))
        val flattened = pages.flatMap { row -> if (id(row) == group) row["subQuestions"].map { id(it) } else listOf(id(row)) }
        val scope = mapOf("questionBankId" to f.bank, "order" to "SEQUENTIAL")
        val preview = call("POST", "/practice/scope-preview", scope, student().token)
        assertEquals(flattened, preview["selectedQuestionIds"].map { UUID.fromString(it.asText()) })

        val version = call("GET", path)["contentVersion"].asLong()
        call("PUT", "$path/chapter-order", mapOf("expectedContentVersion" to version, "ids" to listOf(later, earlier)))
        assertEquals(listOf(last, first), ids(call("GET", "$path/questions?pageSize=2")))
    }

    @Test fun `只允许管理员按最新完整清单调整本课题库`() {
        val f = fixture()
        val other = fixture()
        val url = "/admin/subjects/${f.subject}/bank-order"
        val single = call("GET", url)
        val draft = addBank(f.subject, "草稿")
        call("PUT", url, order(single, ids(single)), status = 409)
        val current = call("GET", url)
        val student = student()
        call("GET", url, token = student.token, status = 403)
        call("PUT", url, order(current, ids(current)), token = student.token, status = 403)
        for (bad in listOf(listOf(draft), listOf(draft, draft), listOf(draft, other.bank))) {
            call("PUT", url, order(current, bad), status = 422)
        }
        assertEquals(current, call("GET", url))
        call("PUT", url, order(current, ids(current).reversed()))
        call("PUT", url, order(current, ids(current)), status = 409)
        call("GET", "/admin/subjects/${UUID.randomUUID()}/bank-order", status = 404)
    }

    @Test fun `仅停用课程可删除且需确认全部题库并保留已发放练习`() {
        val f = fixture()
        val student = student()
        val issued = createPractice(student, f)
        val url = "/admin/subjects/${f.subject}"
        val name = call("GET", url)["name"].asText()
        val list = "/admin/question-banks?subjectId=${f.subject}"
        val active = call("GET", "$url/bank-order")
        call("DELETE", "$url?expectedVersion=1&expectedSnapshot=${active["snapshot"].asText()}", status = 409)
        val update = mapOf("name" to name, "expectedVersion" to 1, "status" to "INACTIVE")
        call("PUT", url, update)
        call("DELETE", "$url?expectedVersion=2", status = 409)
        assertEquals("INACTIVE", call("GET", url)["status"].asText())
        val draft = addBank(f.subject, "草稿")
        call("DELETE", "$url?expectedVersion=2&expectedSnapshot=${active["snapshot"].asText()}", status = 409)
        assertEquals(2, ids(call("GET", list)).size)
        val snapshot = call("GET", "$url/bank-order")["snapshot"].asText()
        call("DELETE", "$url?expectedVersion=1&expectedSnapshot=$snapshot", status = 409)
        call("PUT", "/admin/question-banks/$draft", mapOf("subjectId" to f.subject, "expectedVersion" to 1, "name" to "编辑后的草稿"))
        call("DELETE", "$url?expectedVersion=2&expectedSnapshot=$snapshot", status = 409)
        val refreshed = call("GET", "$url/bank-order")["snapshot"].asText()
        val before = call("GET", "/admin/dashboard")
        val deletion = "$url?expectedVersion=2&expectedSnapshot=$refreshed"
        call("DELETE", deletion, token = student.token, status = 403)
        val key = UUID.randomUUID()
        val result = call("DELETE", deletion, key = key)
        assertEquals(result, call("DELETE", deletion, key = key))
        call("GET", url, status = 404)
        call("GET", "$url/bank-order", status = 404)
        call("PUT", url, update + mapOf("expectedVersion" to 3, "status" to "ACTIVE"), status = 404)
        assertTrue(ids(call("GET", list)).isEmpty())
        val after = call("GET", "/admin/dashboard")
        assertEquals(before["subjectCount"].asLong() - 1, after["subjectCount"].asLong())
        assertEquals(before["questionBankCount"].asLong() - 2, after["questionBankCount"].asLong())
        assertEquals(0, call("GET", "/admin/subjects?keyword=${f.subject.toString().takeLast(12)}")["total"].asInt())
        for (bank in listOf(f.bank, draft)) call("GET", "/admin/question-banks/$bank", status = 404)
        call("GET", "/question-banks/${f.bank}", token = null, status = 404)
        call("POST", "/admin/question-banks", mapOf("subjectId" to f.subject, "name" to "新题库"), status = 422)
        val resumed = call("GET", "/practice/sessions/${id(issued)}", token = student.token)
        assertEquals(issued["items"], resumed["items"])
        val reused = id(call("POST", "/admin/subjects", mapOf("name" to name, "status" to "INACTIVE")))
        assertNotEquals(f.subject, reused)
        call("DELETE", "/admin/subjects/$reused?expectedVersion=1")
        call("GET", "/admin/subjects/$reused", status = 404)
    }
}
