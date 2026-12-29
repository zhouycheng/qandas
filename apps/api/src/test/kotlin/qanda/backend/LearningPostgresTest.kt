package qanda.backend

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import org.junit.jupiter.api.*
import org.junit.jupiter.api.Assertions.*
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.web.server.LocalServerPort
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import org.testcontainers.containers.PostgreSQLContainer
import org.testcontainers.containers.GenericContainer
import org.testcontainers.junit.jupiter.Container
import org.testcontainers.junit.jupiter.Testcontainers
import org.testcontainers.utility.MountableFile
import qanda.backend.admin.*
import qanda.backend.identity.*
import qanda.backend.platform.mail.*
import java.net.URI
import java.net.http.*
import java.nio.file.Files
import java.nio.file.Path
import java.time.*
import java.util.Base64
import java.util.UUID
import java.util.concurrent.Executors
import java.awt.image.BufferedImage
import java.io.ByteArrayOutputStream
import javax.imageio.ImageIO

class LearningPostgresTest : PostgresFixture() {
    @Test fun `miniapp practices eligible favorites across pages and clears only this students favorites`() {
        val s=student()
        val other=student()
        val first=fixture()
        val second=fixture()
        fun extraBank(name: String): Fixture {
            val bank=id(call("POST","/admin/question-banks",mapOf("subjectId" to first.subject,"name" to name)))
            val questions=listOf("SINGLE_CHOICE","TRUE_FALSE").map { id(call("POST","/admin/questions",question(bank,it))) }
            val version=call("GET","/admin/question-banks/$bank")["version"].asLong()
            call("PUT","/admin/question-banks/$bank/publication",mapOf("expectedVersion" to version,"status" to "PUBLISHED"))
            return Fixture(first.subject,bank,questions)
        }
        val extra=extraBank("同科目练习")
        val removed=extraBank("已删除题库")
        val session=createPractice(s,first)
        val changes=answers(session).mapIndexed { index, answer ->
            if (session["items"][index]["question"]["type"].asText()=="SINGLE_CHOICE")
                answer + ("answer" to mapOf("optionKeys" to listOf("B"))) else answer
        }
        finish("/practice/sessions/${id(session)}/finish",mapOf("expectedVersion" to 1,"durationSeconds" to 0,
            "writerToken" to session["writer"]["writerToken"].asText(),"items" to changes),s.token)
        val path="/me/favorites"
        for (q in first.questions+second.questions+extra.questions+removed.questions) call("PUT","$path/$q",token=s.token)
        val preview=call("POST","/practice/scope-preview",mapOf("selectionKind" to "FAVORITE","questionBankId" to first.bank,
            "questionBankIds" to listOf(first.bank,extra.bank),"count" to 2),s.token)
        assertEquals(extra.questions.toSet(),preview["selectedQuestionIds"].map { UUID.fromString(it.asText()) }.toSet(),"顺序练习先出未练过的收藏")
        call("PUT","$path/${first.questions.first()}",token=other.token)
        val version=call("GET","/admin/question-banks/${removed.bank}")["version"].asLong()
        call("DELETE","/admin/question-banks/${removed.bank}?expectedVersion=$version")
        call("POST","/practice/scope-preview",mapOf("selectionKind" to "FAVORITE","questionBankId" to removed.bank),s.token,404)
        call("DELETE",path,token=null,status=401)
        val report=evidenceDir.resolve("miniapp-favorites.json")
        Files.createDirectories(report.parent)
        val builder=ProcessBuilder("node","../miniapp/tests/live-wrong-book.cjs").redirectErrorStream(true).redirectOutput(report.toFile())
        builder.environment().putAll(mapOf("QANDA_TEST_URL" to "http://127.0.0.1:$port","QANDA_TEST_TOKEN" to s.token,
            "QANDA_TEST_USER_ID" to s.id.toString(),"QANDA_TEST_BANK_ID" to first.bank.toString(),"QANDA_TEST_SUBJECT" to first.subject.toString(),
            "QANDA_TEST_FAVORITE_BANK" to extra.bank.toString()))
        val process=builder.start()
        if(!process.waitFor(60,java.util.concurrent.TimeUnit.SECONDS)) { process.destroyForcibly();fail<Unit>("收藏本联调超时") }
        assertEquals(0,process.exitValue(),Files.readString(report))
        assertTrue(json.readTree(Files.readString(report))["passed"].asBoolean())
        val overview=call("GET","/me/learning-overview",token=s.token)
        assertEquals(0,overview["favoriteCount"].asInt())
        assertEquals(1,overview["wrongBookCount"].asInt())
        assertEquals(1,overview["practiceCount"].asInt())
        assertEquals(1,call("GET",path,token=other.token)["total"].asInt())
        val subjectPath="/me/subjects/${first.subject}/favorites"
        call("DELETE",subjectPath,token=null,status=401)
        val subjectKey=UUID.randomUUID()
        call("PUT","$path/${first.questions.first()}",token=s.token)
        assertEquals(1,call("DELETE",subjectPath,token=s.token,key=subjectKey)["removedCount"].asInt())
        call("PUT","$path/${first.questions.first()}",token=s.token)
        call("DELETE",subjectPath,token=s.token,key=subjectKey)
        assertEquals(1,call("GET",path,token=s.token)["total"].asInt())
        val key=UUID.randomUUID()
        assertEquals(1,call("DELETE",path,token=s.token,key=key)["removedCount"].asInt())
        call("PUT","$path/${first.questions.first()}",token=s.token)
        call("DELETE",path,token=s.token,key=key)
        assertEquals(1,call("GET",path,token=s.token)["total"].asInt(),"重放清空请求不得影响新收藏")
    }

    @Test fun `clear excludes confirmed items across finish and retries but keeps learning history`() {
        val f=fixture()
        val learner=student()
        val other=student()
        val path="/me/wrong-questions"
        fun mistake(s: Student): JsonNode {
            val session=createPractice(s,f,"IMMEDIATE")
            val item=session["items"].first { it["question"]["id"].asText()==f.questions.first().toString() }
            val change=mapOf("itemId" to item["itemId"].asText(),"answer" to mapOf("optionKeys" to listOf("B")),"confirmed" to true)
            progress("/practice/sessions/${id(session)}/sync-commands",progressBody(session)+mapOf("items" to listOf(change)),s.token)
            return session
        }
        val session=mistake(learner)
        mistake(other)
        val key=UUID.randomUUID()
        call("DELETE",path,token=null,status=401)
        call("DELETE",path,token=learner.token,key=key)
        val result=finish("/practice/sessions/${id(session)}/finish",mapOf("expectedVersion" to 2,"durationSeconds" to 0,"writerToken" to session["writer"]["writerToken"].asText()),learner.token)
        assertEquals(1,result["objective"]["wrong"].asInt())
        assertEquals(0,call("GET",path,token=learner.token)["total"].asInt())
        assertEquals(1,call("GET",path,token=other.token)["total"].asInt())
        val bank=call("GET","/question-banks?subjectId=${f.subject}&includeProgress=true",token=learner.token)["items"].first()
        assertEquals(0,bank["progress"]["wrongBookCount"].asInt())
        assertEquals(1,bank["progress"]["wrongCount"].asInt())
        mistake(learner)
        call("DELETE",path,token=learner.token,key=key)
        assertEquals(1,call("GET",path,token=learner.token)["items"].single()["wrongCount"].asInt())
    }

    @Test fun `subject clear only removes objective mistakes and legacy global clear keeps saved assessments`() {
        val f = fixture()
        val learner = student()
        val session = createPractice(learner, f)
        val path = "/practice/sessions/${id(session)}"
        val result = finish("$path/finish", mapOf("expectedVersion" to 1, "durationSeconds" to 0,
            "writerToken" to session["writer"]["writerToken"].asText(), "items" to answers(session)), learner.token)
        val essay = result["items"].single { it["question"]["type"].asText() == "SHORT_ANSWER" }
        call("PUT", "$path/items/${essay["itemId"].asText()}/self-assessment",
            mapOf("expectedVersion" to result["version"].asLong(), "assessment" to "WRONG"), learner.token)
        fun pending() = call("GET", "/me/wrong-questions?chip=subjective", token = learner.token)["total"].asInt()
        assertEquals(1, pending())
        call("DELETE", "/me/subjects/${f.subject}/wrong-questions", token = learner.token)
        assertEquals(1, pending())
        call("DELETE", "/me/wrong-questions", token = learner.token)
        assertEquals(0, pending())
        assertEquals(1, call("GET", "$path/result", token = learner.token)["shortAnswer"]["wrong"].asInt())
    }

    @Test fun `miniapp retries a subject with a deleted bank and clears both collections across pages`() {
        val s=student()
        val f=fixture()
        val second=fixture()
        val deleted=id(call("POST","/admin/question-banks",mapOf("subjectId" to f.subject,"name" to "旧题库")))
        val ids=listOf("SINGLE_CHOICE","MULTIPLE_CHOICE","TRUE_FALSE","SHORT_ANSWER").map { id(call("POST","/admin/questions",question(deleted,it))) }
        fun version()=call("GET","/admin/question-banks/$deleted")["version"].asLong()
        call("PUT","/admin/question-banks/$deleted/publication",mapOf("expectedVersion" to version(),"status" to "PUBLISHED"))
        for (source in listOf(f,second,Fixture(f.subject,deleted,ids))) {
            val session=createPractice(s,source)
            val changes=session["items"].map { item ->
                val answer=when(item["question"]["type"].asText()) {
                    "SHORT_ANSWER" -> mapOf("text" to "待自评")
                    "TRUE_FALSE" -> mapOf("value" to true)
                    else -> mapOf("optionKeys" to listOf("C"))
                }
                mapOf("itemId" to item["itemId"].asText(),"answer" to answer,"confirmed" to true)
            }
            val path="/practice/sessions/${id(session)}"
            val result=finish("$path/finish",mapOf("expectedVersion" to 1,"durationSeconds" to 0,"writerToken" to session["writer"]["writerToken"].asText(),"items" to changes),s.token)
            val essay=result["items"].first { it["question"]["type"].asText()=="SHORT_ANSWER" }
            call("PUT","$path/items/${essay["itemId"].asText()}/self-assessment",mapOf("expectedVersion" to result["version"].asLong(),"assessment" to "WRONG"),s.token)
        }
        call("PUT","/me/favorites/${f.questions.first()}",token=s.token)
        call("DELETE","/admin/question-banks/$deleted?expectedVersion=${version()}")
        call("POST","/practice/scope-preview",mapOf("selectionKind" to "WRONG","questionBankId" to f.bank,"questionBankIds" to listOf(f.bank,deleted)),s.token,404)
        val report=evidenceDir.resolve("miniapp-wrong-book.json")
        Files.createDirectories(report.parent)
        val builder=ProcessBuilder("node","../miniapp/tests/live-wrong-book.cjs").redirectErrorStream(true).redirectOutput(report.toFile())
        builder.environment().putAll(mapOf("QANDA_TEST_URL" to "http://127.0.0.1:$port","QANDA_TEST_TOKEN" to s.token,
            "QANDA_TEST_USER_ID" to s.id.toString(),"QANDA_TEST_BANK_ID" to f.bank.toString(),"QANDA_TEST_SUBJECT" to f.subject.toString()))
        val process=builder.start()
        if(!process.waitFor(60,java.util.concurrent.TimeUnit.SECONDS)) { process.destroyForcibly();fail<Unit>("错题本联调超时") }
        assertEquals(0,process.exitValue(),Files.readString(report))
        assertTrue(json.readTree(Files.readString(report))["passed"].asBoolean())
        val overview=call("GET","/me/learning-overview",token=s.token)
        assertEquals(0,overview["wrongBookCount"].asInt())
        assertEquals(9,overview["wrongCount"].asInt())
        assertEquals(3,overview["selfRatedWrongCount"].asInt())
        assertEquals(1,overview["favoriteCount"].asInt())
        assertEquals(0,call("POST","/practice/scope-preview",mapOf("selectionKind" to "WRONG","questionBankId" to f.bank),s.token)["availableCount"].asInt())
    }

    @Test fun `immediate confirmed mistakes enter collections before finish without duplicate scoring`() {
        for(feedback in listOf("IMMEDIATE","AFTER_FINISH")) {
            val learner=student();val f=fixture();val session=createPractice(learner,f,feedback)
            val questionId=f.questions.first();val item=session["items"].first { it["question"]["id"].asText()==questionId.toString() }
            val itemId=item["itemId"].asText();val route="/practice/sessions/${id(session)}/sync-commands"
            val answer=mapOf("itemId" to itemId,"answer" to mapOf("optionKeys" to listOf("B")),"confirmed" to false)
            var saved=progress(route,progressBody(session)+mapOf("items" to listOf(answer)),learner.token)
            fun wrong()=call("GET","/me/wrong-questions",token=learner.token)
            assertEquals(0,wrong()["total"].asInt(),"草稿不收录")
            val confirmed=answer+mapOf("confirmed" to true)
            saved=progress(route,progressBody(session)+mapOf("expectedVersion" to saved["version"].asLong(),"clientSequence" to 2,"items" to listOf(confirmed)),learner.token)
            val time=jdbc.queryForObject("SELECT confirmed_at FROM practice_item WHERE id=?",java.sql.Timestamp::class.java,UUID.fromString(itemId))
            assertEquals(if(feedback=="IMMEDIATE") 1 else 0,wrong()["total"].asInt())
            saved=progress(route,progressBody(session)+mapOf("expectedVersion" to saved["version"].asLong(),"clientSequence" to 3,"items" to listOf(confirmed)),learner.token)
            assertEquals(time,jdbc.queryForObject("SELECT confirmed_at FROM practice_item WHERE id=?",java.sql.Timestamp::class.java,UUID.fromString(itemId)))
            val overview=call("POST","/me/learning-overview",mapOf("pendingSessionIds" to emptyList<UUID>(),"pendingQuestionIds" to listOf(questionId),"pendingItemIds" to listOf(itemId)),learner.token)
            assertEquals(0,overview["practiceCount"].asInt());assertEquals(0,overview["answerAttemptCount"].asInt());assertEquals(0,overview["distinctQuestionCount"].asInt())
            assertEquals(if(feedback=="IMMEDIATE") 1 else 0,overview["wrongBookCount"].asInt())
            assertEquals(if(feedback=="IMMEDIATE") 1 else 0,overview["includedItemIds"].size())
            if(feedback=="IMMEDIATE") {
                assertEquals(1,wrong()["items"][0]["wrongCount"].asInt())
                val scope=call("POST","/practice/scope-preview",mapOf("questionBankId" to f.bank,"selectionKind" to "WRONG","count" to 1),learner.token)
                assertEquals(1,scope["availableCount"].asInt())
                assertEquals(1,overview["collectionQuestionFacts"][0]["wrongCount"].asInt())
            }
            finish("/practice/sessions/${id(session)}/finish",mapOf("expectedVersion" to saved["version"].asLong(),"durationSeconds" to 0,"writerToken" to session["writer"]["writerToken"].asText()),learner.token)
            assertEquals(1,wrong()["total"].asInt());assertEquals(1,wrong()["items"][0]["wrongCount"].asInt(),"交卷不重复累计即时错题")
            val finalOverview=call("GET","/me/learning-overview",token=learner.token)
            assertEquals(1,finalOverview["practiceCount"].asInt());assertEquals(1,finalOverview["answerAttemptCount"].asInt())
        }
    }

    @Test fun `wrong book preference controls new entries while scores and prior entries stay accurate`() {
        val s=student();val f=fixture()
        fun submit(collect: Boolean,correct: Boolean=false) {
            val session=createPractice(s,f);val items=answers(session).map { answer ->
                if(answer["itemId"]==session["items"].first { it["question"]["id"].asText()==f.questions.first().toString() }["itemId"].asText())
                    answer+mapOf("answer" to mapOf("optionKeys" to listOf(if(correct) "A" else "B"))) else answer
            }
            val body=progressBody(session)+mapOf("items" to items)
            val saved=progress("/practice/sessions/${id(session)}/sync-commands",body,s.token)
            val result=finish("/practice/sessions/${id(session)}/finish",mapOf("expectedVersion" to saved["version"].asLong(),"durationSeconds" to 0,"writerToken" to body["writerToken"],"autoAddWrongBook" to collect),s.token)
            assertEquals(if(correct) 0 else 1,result["objective"]["wrong"].asInt())
        }
        fun wrongCount()=call("GET","/me/wrong-questions",token=s.token)["total"].asInt()
        submit(false);assertEquals(0,wrongCount())
        val overview=call("GET","/me/learning-overview",token=s.token)
        assertEquals(1,overview["wrongCount"].asInt());assertEquals(0,overview["wrongBookCount"].asInt())
        val bank=call("GET","/question-banks?subjectId=${f.subject}&includeProgress=true",token=s.token)["items"].first()
        assertEquals(0,bank["progress"]["wrongBookCount"].asInt())
        assertEquals(0,call("POST","/practice/scope-preview",mapOf("questionBankId" to f.bank,"selectionKind" to "WRONG"),s.token)["availableCount"].asInt())
        val retryScope=mapOf("questionBankId" to f.bank,"selectionKind" to "WRONG","questionIds" to listOf(f.questions.first()),"count" to 1)
        assertEquals(1,call("POST","/practice/scope-preview",retryScope,s.token)["selectedCount"].asInt())
        val retry=call("POST","/practice/sessions",mapOf("scope" to retryScope,"expectedContentVersion" to bank["contentVersion"].asLong(),"feedback" to "IMMEDIATE","deviceId" to UUID.randomUUID()),s.token)
        assertEquals(f.questions.first().toString(),retry["items"].single()["question"]["id"].asText())
        assertEquals(0,wrongCount())
        call("POST","/practice/scope-preview",retryScope+mapOf("questionIds" to listOf(f.questions[1])),s.token,422)
        call("POST","/practice/scope-preview",retryScope,student().token,422)
        submit(true);assertEquals(1,wrongCount())
        submit(false);assertEquals(1,wrongCount())
        assertEquals(1,call("GET","/me/wrong-questions?chip=repeat",token=s.token)["total"].asInt())
        assertEquals(1,call("POST","/practice/scope-preview",mapOf("questionBankId" to f.bank,"selectionKind" to "WRONG","collectionChip" to "repeat"),s.token)["availableCount"].asInt())
        submit(false,true);assertEquals(1,wrongCount())
        val corrected=call("GET","/me/wrong-questions",token=s.token)["items"].single()
        assertEquals("CORRECT",corrected["lastOutcome"].asText())
        assertEquals(2,corrected["wrongCount"].asInt())
        assertEquals(1,call("GET","/me/question-collections/summary?kind=WRONG",token=s.token)["facets"].single()["lastCorrectCount"].asInt())
        assertEquals(1,call("GET","/me/learning-overview",token=s.token)["wrongBookCount"].asInt())
        val retryAll=retryScope-"questionIds"
        assertEquals(1,call("POST","/practice/scope-preview",retryAll,s.token)["availableCount"].asInt())
        assertEquals(1,call("POST","/practice/scope-preview",retryScope,s.token)["availableCount"].asInt())
        val again=call("POST","/practice/sessions",mapOf("scope" to retryAll,"expectedContentVersion" to bank["contentVersion"].asLong(),"feedback" to "IMMEDIATE","deviceId" to UUID.randomUUID()),s.token)
        assertEquals(f.questions.first().toString(),again["items"].single()["question"]["id"].asText())
        val path="/me/subjects/${f.subject}/wrong-questions"
        call("DELETE",path,token=null,status=401)
        val key=UUID.randomUUID()
        call("DELETE",path,token=s.token,key=key)
        assertEquals(0,wrongCount())
        assertEquals(0,call("POST","/practice/scope-preview",retryAll,s.token)["availableCount"].asInt())
        submit(true)
        call("DELETE",path,token=s.token,key=key)
        assertEquals(1,call("GET","/me/wrong-questions",token=s.token)["items"].single()["wrongCount"].asInt())
        call("PUT","/admin/questions/${f.questions.first()}",question(f.bank,"SHORT_ANSWER")+mapOf("expectedVersion" to 1))
        assertEquals(0,wrongCount())
        val afterEdit=call("GET","/me/learning-overview",token=s.token)
        assertEquals(0,afterEdit["wrongBookCount"].asInt())
        assertEquals(1,afterEdit["wrongCount"].asInt(),"题型变更不改变原有成绩")
        assertEquals(0,call("POST","/practice/scope-preview",retryAll,s.token)["availableCount"].asInt())
        call("POST","/practice/scope-preview",retryScope,s.token,422)
    }

    @Test fun `activity deduplicates foreground sessions and expires each device independently`() {
        val one=student();val two=student()
        val view=call("GET","/me",token=one.token);val account=view["accountCode"].asText()
        jdbc.update("UPDATE email_challenge SET created_at=created_at-interval '61 seconds' WHERE email_key=?",one.email)
        val challenge=call("POST","/auth/email-challenges",mapOf("purpose" to "LOGIN","email" to one.email),null,201)
        val extra=call("POST","/auth/email-code-sessions",mapOf("challengeId" to id(challenge),"code" to code(id(challenge)),"deviceId" to UUID.randomUUID()),null)["accessToken"].asText()
        call("POST","/me/activity/heartbeat",token=one.token)
        call("POST","/me/activity/heartbeat",token=extra)
        call("POST","/me/activity/heartbeat",token=two.token)
        val query="/admin/statistics/online-users?keyword="+account
        assertEquals(1,call("GET",query)["total"].asInt())
        assertEquals(2,call("GET",query)["items"].single()["onlineSessionCount"].asInt())
        eventually { jdbc.queryForObject("SELECT count(*) FROM user_activity WHERE user_id=? AND activity_date=(now() AT TIME ZONE 'Asia/Shanghai')::date",Int::class.java,one.id)==1 }
        val sampled=onlineUsers.list(account,qanda.backend.platform.http.PageSpec(1,20))
        assertEquals(1L,sampled.total);assertEquals(one.id,sampled.items.single().userId)
        jdbc.update("UPDATE session_presence SET foreground_seen_at=now()-interval '121 seconds' WHERE session_id=?",sessionService.authenticate(one.token).sessionId)
        assertEquals(1,call("GET",query)["items"].single()["onlineSessionCount"].asInt())
        call("DELETE","/auth/sessions/current",token=extra)
        assertEquals(0,call("GET",query)["total"].asInt())
        call("POST","/me/activity/heartbeat",token=extra,status=401)
    }

    @Test fun `shared content recommendation choice practice grading feedback and real statistics form one HTTP loop`() {
        val s=student();val empty=call("GET","/me",token=s.token);assertFalse(empty.has("majorId"))
        val college=id(call("POST","/admin/colleges",mapOf("name" to "学院${UUID.randomUUID()}","code" to UUID.randomUUID().toString())))
        val major=id(call("POST","/admin/majors",mapOf("collegeId" to college,"name" to "专业","code" to "M1")))
        val f=fixture(listOf(mapOf("majorId" to major)))
        fun recommendedSubjectCount(query: String=""): Int {
            var page=1;var total: Int;var count=0
            do {
                val result=call("GET","/me/recommendations?page=$page&pageSize=100$query",token=s.token)
                count+=result["items"].count { it["subject"]["id"].asText()==f.subject.toString() }
                total=result["total"].asInt();page++
            } while((page-1)*100<total)
            return count
        }
        assertEquals(0,recommendedSubjectCount())
        assertEquals(1,recommendedSubjectCount("&majorId=$major"))
        call("GET","/question-banks/${f.bank}",token=s.token)
        call("PUT","/me/profile",mapOf("expectedVersion" to empty["version"].asLong(),"nickname" to "自主注册用户"),s.token)
        assertEquals("自主注册用户",jdbc.queryForObject("SELECT nickname FROM user_account WHERE id=?",String::class.java,s.id))
        assertFalse(call("GET","/me",token=s.token).has("collegeId"))
        assertEquals(0,recommendedSubjectCount())
        assertEquals(1,recommendedSubjectCount("&majorId=$major"))
        call("PUT","/me/favorites/${f.questions.first()}",token=s.token)
        val session=createPractice(s,f);val sessionId=id(session)
        session["items"].forEach { assertTrue(it["question"]["explanation"].isNull);assertTrue(it["question"]["correctAnswer"].isNull);assertTrue(it["question"]["referenceAnswer"].isNull) }
        val originalItem=session["items"].first { it["question"]["type"].asText()=="TRUE_FALSE" }
        val originalQuestion=UUID.fromString(originalItem["question"]["id"].asText())
        call("PUT","/admin/questions/$originalQuestion",question(f.bank,"TRUE_FALSE")+mapOf("stem" to "更新后的题干","correctValue" to true,"expectedVersion" to 1))
        val progress=mapOf("expectedVersion" to 1,"currentIndex" to 1,"durationSeconds" to 0,"items" to answers(session),"writerToken" to session["writer"]["writerToken"].asText(),"clientSequence" to 1)
        val saved=progress("/practice/sessions/$sessionId/sync-commands",progress,s.token)
        progress("/practice/sessions/$sessionId/sync-commands",progress,s.token,409)
        val restored=call("GET","/practice/sessions/$sessionId",token=s.token)
        assertEquals(session["items"].map { it["itemId"].asText() },restored["items"].map { it["itemId"].asText() })
        assertEquals("原题TRUE_FALSE",restored["items"].first { it["question"]["type"].asText()=="TRUE_FALSE" }["question"]["stem"].asText())
        val finish=mapOf("expectedVersion" to saved["version"].asLong(),"durationSeconds" to 0,"writerToken" to session["writer"]["writerToken"].asText())
        val result=finish("/practice/sessions/$sessionId/finish",finish,s.token)
        assertEquals(result,call("GET","/practice/sessions/$sessionId/result",token=s.token))
        assertEquals(1,call("GET","/admin/students/${s.id}/statistics?period=ALL")["practiceCount"].asInt())
        assertEquals(3,result["objective"]["correct"].asInt());assertEquals(1,result["shortAnswer"]["unrated"].asInt())
        assertEquals(result["id"],call("GET","/practice/sessions/$sessionId/result",token=s.token)["id"])
        assertEquals(1,jdbc.queryForObject("SELECT count(*) FROM practice_result WHERE session_id=?",Int::class.java,sessionId))
        val short=result["items"].first { it["question"]["type"].asText()=="SHORT_ANSWER" }
        call("PUT","/practice/sessions/$sessionId/items/${short["itemId"].asText()}/self-assessment",mapOf("expectedVersion" to result["version"].asLong(),"assessment" to "WRONG"),s.token)
        val stats=call("GET","/me/statistics?period=ALL",token=s.token);assertEquals(1,stats["practiceCount"].asInt());assertEquals(3,stats["correctCount"].asInt());assertEquals(1,stats["selfRatedWrongCount"].asInt())
        assertEquals(0,call("GET","/me/wrong-questions",token=s.token)["total"].asInt())
        assertEquals(1,call("GET","/me/favorites",token=s.token)["total"].asInt())
        val feedback=id(call("POST","/me/question-feedback",mapOf("questionId" to originalQuestion,"revisionId" to originalItem["question"]["revisionId"].asText(),"category" to "ANSWER","body" to "请核查参考答案"),s.token))
        call("PUT","/admin/question-feedback/$feedback",mapOf("expectedVersion" to 1,"status" to "RESOLVED","response" to "已核实并修正"))
        val reply=call("GET","/me/question-feedback",token=s.token)["items"].first { it["id"].asText()==feedback.toString() }
        assertEquals("原题TRUE_FALSE",reply["question"]["stem"].asText());assertEquals("已核实并修正",reply["response"].asText())
        assertTrue(call("GET","/admin/question-feedback")["items"].any { it["id"].asText()==feedback.toString() })
        val request=id(call("POST","/me/course-requests",mapOf("courseName" to "尚未提供的课程","body" to "希望增加复习题库"),s.token))
        call("PUT","/admin/course-requests/$request",mapOf("expectedVersion" to 1,"status" to "IN_PROGRESS","response" to "正在整理"))
        assertEquals("IN_PROGRESS",call("GET","/me/course-requests",token=s.token)["items"].first()["status"].asText())
        assertTrue(call("GET","/admin/course-requests")["items"].any { it["id"].asText()==request.toString() })
        call("GET","/admin/statistics/activity");call("GET","/admin/statistics/rankings");
        assertTrue(call("GET","/admin/dashboard")["answeredCount"].asInt()>=4)
    }

    @Test fun `statistics use Shanghai calendar days and count one user once across repeated activity`() {
        val s=student();val f=fixture();val session=createPractice(s,f)
        val result=finish("/practice/sessions/${id(session)}/finish",mapOf("expectedVersion" to 1,"durationSeconds" to 0,"writerToken" to session["writer"]["writerToken"].asText(),"items" to answers(session)),s.token)
        jdbc.update("UPDATE practice_session SET submitted_at=? WHERE id=?",java.sql.Timestamp.from(Instant.parse("2026-10-27T16:30:00Z")),id(session))
        val days=call("GET","/me/statistics/days?startDate=2026-10-27&endDateExclusive=2026-10-29",token=s.token)
        assertEquals(0,days[0]["practiceCount"].asInt());assertEquals(1,days[1]["practiceCount"].asInt())
        val daily=call("GET","/me/statistics?period=DAY&periodDate=2026-10-28",token=s.token)
        assertEquals(1,daily["practiceCount"].asInt());assertEquals(3,daily["correctCount"].asInt())
        activityProjection.drain()
        assertEquals(1,jdbc.queryForObject("SELECT count(*) FROM user_activity WHERE user_id=?",Int::class.java,s.id))
    }

    @Test fun `activity projection drains a burst beyond the old batch limit`() {
        val owner=student()
        org.springframework.transaction.support.TransactionTemplate(transactionManager).executeWithoutResult { status ->
            jdbc.update("INSERT INTO domain_event_outbox(id,user_id,occurred_at) SELECT gen_random_uuid(),?,timestamp with time zone '2026-10-27 16:00:00+00'+n*interval '1 second' FROM generate_series(1,450) n",owner.id)
            activityProjection.drain()
            assertEquals(0,jdbc.queryForObject("SELECT count(*) FROM domain_event_outbox WHERE user_id=? AND processed_at IS NULL",Int::class.java,owner.id))
            assertEquals(1,jdbc.queryForObject("SELECT count(*) FROM user_activity WHERE user_id=? AND activity_date='2026-10-28'",Int::class.java,owner.id))
            assertEquals(Instant.parse("2026-10-27T16:00:01Z"),jdbc.queryForObject("SELECT first_seen_at FROM user_activity WHERE user_id=? AND activity_date='2026-10-28'",java.sql.Timestamp::class.java,owner.id)!!.toInstant())
            assertEquals(Instant.parse("2026-10-27T16:07:30Z"),jdbc.queryForObject("SELECT last_seen_at FROM user_activity WHERE user_id=? AND activity_date='2026-10-28'",java.sql.Timestamp::class.java,owner.id)!!.toInstant())
            status.setRollbackOnly()
        }
    }

    @Test fun `statistics reject dates outside the supported database range`() {
        val s=student();val date="%2B999999999-12-31"
        call("GET","/me/statistics?period=DAY&periodDate=$date",token=s.token,status=422)
        call("GET","/admin/students/${s.id}/statistics?period=DAY&periodDate=$date",status=422)
        call("GET","/admin/statistics/activity?period=DAY&periodDate=$date",status=422)
        call("GET","/admin/statistics/rankings?period=DAY&periodDate=$date",status=422)
        call("GET","/me/statistics/days?startDate=$date&endDateExclusive=$date",token=s.token,status=422)
    }

    @Test fun `paged collections keep whole summaries and server selected practice scope`() {
        val s=student();val other=student();val f=fixture()
        val extra=(1..3).map { id(call("POST","/admin/questions",question(f.bank,"SINGLE_CHOICE"))) }
        val ids=f.questions+extra
        ids.forEach { call("PUT","/me/favorites/$it",token=s.token) }
        val summary=call("GET","/me/question-collections/summary?kind=FAVORITE",token=s.token)
        assertEquals(7,summary["total"].asInt());assertEquals(7,summary["pendingCount"].asInt())
        assertEquals(7,summary["facets"].sumOf { it["count"].asInt() })
        assertEquals(0,call("GET","/me/question-collections/summary?kind=FAVORITE",token=other.token)["total"].asInt())
        val first=call("GET","/me/favorites?page=1&pageSize=5&chip=pending&sort=old&subjectId=${f.subject}",token=s.token)
        val second=call("GET","/me/favorites?page=2&pageSize=5&questionBankId=${f.bank}",token=s.token)
        assertEquals(7,first["total"].asInt());assertEquals(5,first["items"].size());assertEquals(2,second["items"].size())
        assertEquals("复习题库",first["items"][0]["questionBankName"].asText())
        call("GET","/me/favorites?chip=repeat",token=s.token,status=422)
        call("GET","/me/question-collections/summary?kind=UNKNOWN",token=s.token,status=422)
        val questions=call("GET","/questions?keyword=%E5%8E%9F%E9%A2%98&pageSize=5&view=summary",token=s.token)
        assertTrue(questions["total"].asInt()>=7);assertEquals(5,questions["items"].size())
        questions["items"].forEach { assertTrue(it["correctAnswer"].isNull);assertTrue(it["explanation"].isNull);assertEquals(0,it["options"].size()) }
        val full=call("GET","/questions/${ids.first()}",token=s.token)
        assertEquals(3,full["options"].size())
        call("GET","/questions?keyword=原题&view=summary&pageSize=5",token=s.token)
        call("GET","/questions?keyword=原题&view=invalid",token=s.token,status=422)
        val bank=call("GET","/question-banks/${f.bank}",token=s.token)
        val session=call("POST","/practice/sessions",mapOf("scope" to mapOf("questionBankId" to f.bank,"selectionKind" to "FAVORITE","collectionChip" to "pending","count" to 7),"expectedContentVersion" to bank["contentVersion"].asLong(),"feedback" to "AFTER_FINISH","deviceId" to UUID.randomUUID()),s.token)
        assertEquals(7,session["items"].size());assertEquals(7,session["favoriteQuestionIds"].size())
        val items=session["items"].map { item -> mapOf("itemId" to item["itemId"].asText(),"answer" to when(item["question"]["type"].asText()) {
            "TRUE_FALSE" -> mapOf("value" to true);"SHORT_ANSWER" -> mapOf("text" to "练习回答");else -> mapOf("optionKeys" to listOf("C"))
        },"confirmed" to true) }
        progress("/practice/sessions/${id(session)}/sync-commands",mapOf("expectedVersion" to 1,"writerToken" to session["writer"]["writerToken"].asText(),"clientSequence" to 1,"currentIndex" to 0,"durationSeconds" to 0,"items" to items),s.token)
        finish("/practice/sessions/${id(session)}/finish",mapOf("expectedVersion" to 2,"durationSeconds" to 0,"writerToken" to session["writer"]["writerToken"].asText()),s.token)
        val wrong=call("GET","/me/wrong-questions?pageSize=5&sort=urgent&chip=recent",token=s.token)
        assertEquals(6,wrong["total"].asInt());assertEquals(5,wrong["items"].size())
        val wrongSummary=call("GET","/me/question-collections/summary?kind=WRONG",token=s.token)
        assertEquals(6,wrongSummary["total"].asInt());assertEquals(6,wrongSummary["wrongCount"].asInt());assertEquals(0,wrongSummary["repeatCount"].asInt())
        val overview=call("GET","/me/learning-overview",token=s.token)
        assertEquals(7,overview["answeredCount"].asInt());assertEquals(6,overview["wrongCount"].asInt());assertEquals(7,overview["favoriteCount"].asInt())
        assertEquals(1,overview["practiceCount"].asInt());assertTrue(overview["recentSession"].isNull)
        val progressBanks=call("GET","/question-banks?subjectId=${f.subject}&includeProgress=true",token=s.token)
        assertEquals(7,progressBanks["items"][0]["activeQuestionCount"].asInt());assertEquals(7,progressBanks["items"][0]["progress"]["answeredCount"].asInt())
        call("GET","/subjects?includeProgress=true",token=s.token)
        val subject=call("GET","/subjects/${f.subject}?includeProgress=true",token=s.token)
        assertEquals(7,subject["questionCount"].asInt());assertEquals(1,subject["bankCount"].asInt());assertEquals(7,subject["progress"]["answeredCount"].asInt())
        val after=call("GET","/me/question-collections/summary?kind=FAVORITE",token=s.token)
        assertEquals(7,after["practicedCount"].asInt());assertEquals(0,after["pendingCount"].asInt())
        val repeat=call("GET","/me/wrong-questions?chip=repeat&pageSize=5",token=s.token);assertEquals(0,repeat["total"].asInt())
        call("PUT","/admin/questions/${extra.first()}",question(f.bank,"SINGLE_CHOICE")+mapOf("status" to "INACTIVE","expectedVersion" to 1))
        val reduced=call("GET","/question-banks?subjectId=${f.subject}&includeProgress=true",token=s.token)["items"][0]
        assertEquals(6,reduced["activeQuestionCount"].asInt());assertEquals(6,reduced["progress"]["answeredCount"].asInt())
        assertEquals(7,call("GET","/me/learning-overview",token=s.token)["answeredCount"].asInt())
        assertEquals(7,call("GET","/me/question-collections/summary?kind=FAVORITE",token=s.token)["total"].asInt())
        val scope=mapOf("questionBankId" to f.bank,"selectionKind" to "WRONG","count" to 1)
        val retry=call("POST","/practice/sessions",mapOf("scope" to scope,"expectedContentVersion" to reduced["contentVersion"].asLong(),
            "feedback" to "AFTER_FINISH","deviceId" to UUID.randomUUID()),s.token)
        val retried=retry["items"].single()["question"]["id"].asText()
        finish("/practice/sessions/${id(retry)}/finish",mapOf("expectedVersion" to 1,"durationSeconds" to 0,
            "writerToken" to retry["writer"]["writerToken"].asText(),"items" to answers(retry)),s.token)
        val next=call("POST","/practice/scope-preview",scope,s.token)
        assertEquals(5,next["availableCount"].asInt(),"答对后仍可重练")
        assertNotEquals(retried,next["selectedQuestionIds"].single().asText(),"有限题量时优先练习尚未改对的题目")
        val all=call("POST","/practice/scope-preview",scope+("count" to 5),s.token)
        assertEquals(retried,all["selectedQuestionIds"].last().asText())
    }

}
