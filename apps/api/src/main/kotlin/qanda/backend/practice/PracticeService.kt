package qanda.backend.practice

import com.fasterxml.jackson.databind.ObjectMapper
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import qanda.backend.content.QuestionView
import qanda.backend.content.api.ContentLibrary
import qanda.backend.content.api.BankReference
import qanda.backend.content.api.RevisionReference
import qanda.backend.platform.http.*
import qanda.backend.platform.security.TransactionLocks
import qanda.backend.platform.security.Actor
import qanda.backend.platform.events.ActivityEvents
import qanda.backend.sync.api.WriteOwnership
import qanda.backend.sync.api.WriteState
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.util.UUID

@Service
@Transactional
class PracticeService(private val rows: PracticeSessionMapper,private val results: PracticeResultMapper,
                      private val content: ContentLibrary,
                      private val sql: PracticeQueries,private val system: TransactionLocks,private val clock: Clock,private val json: ObjectMapper,
                      private val clientResults: ClientPracticeResults,private val ownership: WriteOwnership,private val activity: ActivityEvents,private val selections: PracticeSelections,private val presence: WriterPresence) {
    private fun validateScope(actor: Actor?,scope: ScopeInput): List<BankReference> {
        if(scope.count !in 1..1000 || scope.order !in setOf("SEQUENTIAL","RANDOM") || scope.selectionKind !in setOf("NORMAL","WRONG","FAVORITE")) invalid("/scope")
        if(actor==null && scope.selectionKind!="NORMAL") forbidden()
        val chips=when(scope.selectionKind) { "WRONG" -> setOf("all","repeat","recent","subjective");"FAVORITE" -> setOf("all","pending","practiced");else -> setOf("all") }
        if(scope.collectionChip !in chips) invalid("/scope/collectionChip")
        val ids=scope.questionBankIds.ifEmpty { listOf(scope.questionBankId) }
        if(ids.size>100 || ids.distinct().size!=ids.size || scope.questionBankId !in ids) invalid("/scope/questionBankIds")
        val banks=ids.map { content.bank(actor,it) }
        if(banks.map { it.subjectId }.distinct().size!=1) invalid("/scope/questionBankIds","QUESTION_SCOPE_MISMATCH","请选择同一科目下的题库")
        if(scope.chapterIds.size>100 || scope.chapterIds.distinct().size!=scope.chapterIds.size) invalid("/scope/chapterIds")
        scope.chapterIds.forEach { if(banks.none { bank -> content.chapterBelongs(it,bank.id) }) invalid("/scope/chapterIds") }
        if(scope.questionIds.size>1000 || scope.questionIds.distinct().size!=scope.questionIds.size) invalid("/scope/questionIds")
        if(scope.questionIds.isNotEmpty() && sql.eligibleCount(actor?.id,scope)!=scope.questionIds.size.toLong()) invalid("/scope/questionIds","QUESTION_SCOPE_MISMATCH","所选题目不属于当前可练习范围")
        if(scope.selectionKind=="NORMAL" && scope.questionIds.isNotEmpty()) {
            val parents=content.questions(scope.questionIds).mapNotNull { it.readingParentId }.distinct()
            if(content.readingChildrenFor(parents).any { it.status=="ACTIVE" && it.id !in scope.questionIds }) invalid("/scope/questionIds","READING_GROUP_INCOMPLETE","普通练习请按完整阅读题组选择")
        }
        return banks
    }
    fun preview(actor: Actor?,scope: ScopeInput): ScopeView {
        val banks=validateScope(actor,scope);val selected=selections.preview(actor?.id,scope,banks)
        return ScopeView(selected.availableCount,banks.first { it.id==scope.questionBankId }.contentVersion,selected.questions.size,selected.questions.map { it.id!! },banks.associate { it.id to it.contentVersion })
    }
    private fun lockScope(actor: Actor?,scope: ScopeInput,expected: Long,versions: Map<UUID,Long>): List<BankReference> {
        val banks=validateScope(actor,scope)
        if((banks.size>1 || versions.isNotEmpty()) && versions.keys!=banks.map { it.id }.toSet()) invalid("/expectedContentVersions")
        val locked=banks.sortedBy { it.id }.map { content.lockBank(it.id) }
        locked.forEach { bank ->
            content.bank(actor,bank.id)
            requireVersion(versions[bank.id] ?: expected,bank.contentVersion)
        }
        validateScope(actor,scope)
        return locked
    }
    private fun grading(id: UUID,q: QuestionView)=OfflineGrading(id,q.correctAnswer,q.correctValue,q.referenceAnswer,q.explanation,q.blanks,q.blankMatch,q.scoringPoints,q.id,q.revisionId,q.material?.revisionId)
    private fun display(q: QuestionView): QuestionView = q.copy(
        correctAnswer=null, correctValue=null, referenceAnswer=null, explanation=null, blanks=null, blankMatch=null, scoringPoints=null,
        assetIds=q.assetIds - q.answerOnlyAssetIds, subQuestions=q.subQuestions.map(::display))
    private fun validateConfiguration(mode: String?,timeLimitSeconds: Int?) {
        if(mode!=null && mode !in setOf("order","practice","test","view")) invalid("/mode")
        if(timeLimitSeconds!=null && (timeLimitSeconds !in 1..86400 || mode=="view")) invalid("/timeLimitSeconds")
    }
    fun trialSnapshot(input: TrialSnapshotInput): TrialSnapshotView {
        validateConfiguration(input.mode,input.timeLimitSeconds)
        val banks=lockScope(null,input.scope,input.expectedContentVersion,input.expectedContentVersions)
        val bank=banks.first { it.id==input.scope.questionBankId }
        if(input.feedback !in setOf("IMMEDIATE","AFTER_FINISH")) invalid("/feedback")
        val selected=selections.choose(null,input.scope,banks)
        if(selected.isEmpty()) invalid("/scope/count","INSUFFICIENT_QUESTIONS","请增加题量以容纳完整题组")
        val grading=mutableListOf<OfflineGrading>()
        val full=content.revisions(selected.map { RevisionReference(it.id!!) },true)
        val items=selected.mapIndexed { position,q ->
            val id=UUID.randomUUID();val answer=full[position]
            grading.add(grading(id,answer))
            PracticeItemView(id,position,if(input.mode=="view") answer else display(answer),null,false,false,null,null)
        }
        return TrialSnapshotView(UUID.randomUUID(),bank.id!!,input.feedback,
            PracticeConfiguration(input.scope.chapterIds,items.size,input.scope.order,"NORMAL",input.feedback,bank.contentVersion,selected.map { it.id!! },mode=input.mode,timeLimitSeconds=input.timeLimitSeconds,questionBankIds=banks.map { it.id },contentVersions=banks.associate { it.id to it.contentVersion }),items,grading,clock.instant())
    }
    fun create(actor: Actor,input: CreatePracticeInput): PracticeView {
        validateConfiguration(input.mode,input.timeLimitSeconds)
        system.lock("practice:${actor.id}:${input.scope.questionBankId}")
        // Lock every selected bank in stable order before pinning question revisions.
        val banks=lockScope(actor,input.scope,input.expectedContentVersion,input.expectedContentVersions)
        val bank=banks.first { it.id==input.scope.questionBankId }
        if(input.feedback !in setOf("IMMEDIATE","AFTER_FINISH")) invalid("/feedback")
        val chosen=selections.choose(actor.id,input.scope,banks)
        if(chosen.isEmpty()) invalid("/scope/count","INSUFFICIENT_QUESTIONS","请增加题量以容纳完整题组")
        val session=PracticeSession().apply { id=UUID.randomUUID();userId=actor.id;bankId=bank.id;bankName=bank.name;selectionKind=input.scope.selectionKind;questionOrder=input.scope.order;feedback=input.feedback;createdAt=clock.instant();updatedAt=createdAt }
        session.configurationSnapshot=json.writeValueAsString(PracticeConfiguration(input.scope.chapterIds,chosen.size,input.scope.order,input.scope.selectionKind,input.feedback,bank.contentVersion,chosen.map { it.id!! },input.scope.collectionChip,input.mode,input.timeLimitSeconds,banks.map { it.id },banks.associate { it.id to it.contentVersion }))
        session.writerDeviceId=input.deviceId;session.writerToken=UUID.randomUUID()
        rows.insert(session)
        ownership.create(session.id!!,writeState(session))
        val pinned=content.revisions(chosen.map { RevisionReference(it.id!!) },true)
        val issued = pinned.mapIndexed { index, question ->
            PracticeItem().apply {
                id = UUID.randomUUID()
                sessionId = session.id
                questionId = question.id
                revisionId = question.revisionId
                materialRevisionId = question.material?.revisionId
                issuedChapterId = question.chapterId
                issuedStatus = question.status
                issuedVersion = question.version
                position = index
            }
        }
        sql.insertItems(issued)
        activity.record(actor.id)
        return view(session,input.deviceId,true,issued,pinned)
    }
    private fun owned(userId: UUID,id: UUID,lock: Boolean=false): PracticeSession {
        val row=(if(lock) sql.lockSession(id) else rows.selectById(id)) ?: missing();if(row.userId!=userId) missing()
        val state=ownership.read(id)
        row.writerDeviceId=state.deviceId;row.writerToken=state.token;row.acknowledgedSequence=state.acknowledgedSequence
        return row
    }
    private fun writeState(row: PracticeSession)=WriteState(row.writerDeviceId,row.writerToken,row.acknowledgedSequence)
    fun admitProgress(actor: Actor,id: UUID,input: ProgressInput): Long {
        val row=owned(actor.id,id,true);writer(row,input.writerToken)
        if(ownership.transfer(id).sealed) conflict("WRITER_REVOKED","本次练习已在其他设备继续")
        if(row.status!="IN_PROGRESS") conflict("SESSION_CLOSED","练习已结束")
        if(input.kind !in setOf("SAVE","FINISH") || input.clientSequence<=0 || input.durationSeconds<0) invalid("/command")
        if(input.items.size>1000 || input.items.map { it.itemId }.distinct().size!=input.items.size) invalid("/items")
        duration(row,input.durationSeconds)
        return row.version
    }
    private fun answer(item: PracticeItem,choices: List<String>): AnswerInput? {
        return when { choices.isNotEmpty() -> AnswerInput(optionKeys=choices);item.answerBoolean!=null -> AnswerInput(value=item.answerBoolean);item.answerText!=null -> AnswerInput(text=item.answerText);item.answerBlanks!=null -> AnswerInput(blanks=json.readValue(item.answerBlanks,Array<String>::class.java).toList());else -> null }
    }
    private fun views(session: PracticeSession,items: List<PracticeItem> = sql.items(session.id!!),
                      full: List<QuestionView> = content.revisions(items.map { RevisionReference(it.questionId!!,it.revisionId,it.materialRevisionId) },true),
                      choices: Map<UUID?,List<PracticeChoiceRow>> = if(items.isEmpty()) emptyMap() else sql.batchChoices(items.map { it.id!! }).groupBy { it.itemId }): List<PracticeItemView> {
        val configuration=json.readValue(session.configurationSnapshot,PracticeConfiguration::class.java)
        return items.zip(full).map { (item,question) ->
            val revision = question.copy(chapterId=item.issuedChapterId, status=item.issuedStatus, version=item.issuedVersion)
            val reveal=session.status=="SUBMITTED" || configuration.mode=="view" || session.feedback=="IMMEDIATE" && item.confirmed && revision.type!="SHORT_ANSWER"
            PracticeItemView(item.id!!,item.position,if(reveal) revision else display(revision),answer(item,choices[item.id].orEmpty().map { it.optionKey }),item.confirmed,item.marked,item.outcome.takeIf { reveal || revision.type=="MARKDOWN" },item.selfAssessment.takeIf { reveal })
        }
    }
    private fun writerView(row: PracticeSession,deviceId: UUID?): WriterView = WriterView(
        row.writerDeviceId,row.writerToken.takeIf { deviceId!=null && row.writerDeviceId==deviceId },row.version,row.acknowledgedSequence,ownership.transfer(row.id!!).epoch)
    private fun view(row: PracticeSession,deviceId: UUID?=null,offline: Boolean=false,issued: List<PracticeItem> = sql.items(row.id!!),
                     full: List<QuestionView> = content.revisions(issued.map { RevisionReference(it.questionId!!,it.revisionId,it.materialRevisionId) },true)): PracticeView {
        val grading=if(offline) issued.zip(full).map { (item,q) -> grading(item.id!!,q) } else null
        val items=views(row,issued,full)
        val config=json.readValue(row.configurationSnapshot,PracticeConfiguration::class.java)
        return PracticeView(row.id!!,row.bankId!!,row.status,row.version,row.currentIndex,row.durationSeconds,row.feedback,items,row.createdAt,
            config,grading,writerView(row,deviceId),content.favorites(row.userId!!,items.map { it.question.id }),config.title(row.bankName))
    }
    fun read(userId: UUID,id: UUID): PracticeView = view(owned(userId,id))
    fun version(userId: UUID,id: UUID)=owned(userId,id).version
    fun lockSync(userId: UUID,id: UUID) { owned(userId,id,true) }
    private fun writer(row: PracticeSession,token: UUID) {
        if(row.writerToken!=token) conflict("WRITER_REVOKED","答题设备已切换，请从练习记录重新打开")
    }
    private fun requireTransferReady(row: PracticeSession) {
        if(row.status!="IN_PROGRESS") conflict("SESSION_CLOSED","练习已结束")
        ownership.requireDrained(row.id!!)
        if(!ownership.transferReady(row.id!!)) conflict("SYNC_PENDING","请先在原设备完成答题同步")
    }
    fun releaseWriter(actor: Actor,id: UUID,input: ExpectedVersionInput): MutationResult {
        val row=owned(actor.id,id,true);writer(row,input.writerToken);requireVersion(input.expectedVersion,row.version)
        requireTransferReady(row)
        val transfer=ownership.transfer(id)
        if(transfer.state=="WAITING" && transfer.expiresAt!!.isAfter(clock.instant())) assignWriter(row,transfer.deviceId,true)
        else assignWriter(row,null,false)
        return MutationResult(id,row.version)
    }
    private fun assignWriter(row: PracticeSession,deviceId: UUID?,claimed: Boolean) {
        val id=row.id!!
        if(claimed) ownership.transfer(id).expiresAt?.let { presence.completed(it) }
        row.writerDeviceId=deviceId;row.writerToken=deviceId?.let { UUID.randomUUID() };row.version++;row.updatedAt=clock.instant()
        ownership.save(id,writeState(row));ownership.rotate(id,claimed);rows.updateById(row)
        presence.signal(id,if(deviceId==null) "WRITER_RELEASED" else "WRITER_CHANGED",ownership.transfer(id).epoch)
    }
    fun claimWriter(actor: Actor,id: UUID,input: ClaimWriterInput,key: UUID): WriterClaimView {
        val row=owned(actor.id,id,true)
        if(row.status!="IN_PROGRESS") conflict("SESSION_CLOSED","练习已结束")
        val transfer=ownership.transfer(id)
        if(transfer.epoch!=input.expectedEpoch) conflict("WRITER_CHANGED","答题设备状态已更新，请重新打开练习")
        if(transfer.state=="WAITING" && transfer.expiresAt!!.isAfter(clock.instant())) conflict("TAKEOVER_PENDING","另一台设备正在接续，请稍后重试")
        if(ownership.finishing(id)) conflict("SESSION_CLOSED","练习正在交卷")
        ownership.request(id,key,input.deviceId,clock.instant().plusSeconds(60))
        presence.signal(id,"DRAIN_WRITER",transfer.epoch)
        advanceWriter(row)
        return claimView(row,input.deviceId)
    }
    private fun advanceWriter(row: PracticeSession) {
        val id=row.id!!;val transfer=ownership.transfer(id)
        if(transfer.state!="WAITING") return
        if(!transfer.expiresAt!!.isAfter(clock.instant()) || row.status!="IN_PROGRESS") { ownership.expire(id);return }
        if(presence.active(id,row.writerToken)) return
        ownership.seal(id)
        if(ownership.transferReady(id)) {
            ownership.requireDrained(id)
            assignWriter(row,transfer.deviceId,true)
        }
    }
    private fun claimView(row: PracticeSession,deviceId: UUID): WriterClaimView {
        val transfer=ownership.transfer(row.id!!)
        return WriterClaimView(transfer.requestId!!,transfer.state!!,writerView(row,deviceId),transfer.expiresAt)
    }
    fun writerStatus(actor: Actor,id: UUID,deviceId: UUID): WriterStatusView {
        val row=owned(actor.id,id,true);advanceWriter(row)
        val transfer=ownership.transfer(id)
        return WriterStatusView(row.status,writerView(row,deviceId),if(transfer.requestId!=null && transfer.deviceId==deviceId && transfer.state!=null) claimView(row,deviceId) else null,transfer.state=="WAITING")
    }
    fun connectWriter(actor: Actor,id: UUID,deviceId: UUID,token: UUID?,epoch: Long): WriterStatusView {
        val row=owned(actor.id,id,true)
        if(ownership.transfer(id).let { it.state=="WAITING" && !it.expiresAt!!.isAfter(clock.instant()) }) ownership.expire(id)
        val transfer=ownership.transfer(id)
        if(token!=null) {
            writer(row,token)
            if(row.writerDeviceId!=deviceId || transfer.epoch!=epoch || transfer.sealed || row.status!="IN_PROGRESS") conflict("WRITER_REVOKED","本次练习已在其他设备继续")
            presence.open(id,token,epoch)
        }
        return WriterStatusView(row.status,writerView(row,deviceId),if(transfer.requestId!=null && transfer.deviceId==deviceId && transfer.state!=null) claimView(row,deviceId) else null,transfer.state=="WAITING")
    }
    fun snapshot(actor: Actor,id: UUID,deviceId: UUID,token: UUID): PracticeView {
        val row=owned(actor.id,id);writer(row,token)
        if(row.writerDeviceId!=deviceId) conflict("WRITER_REQUIRED","请在创建练习的设备继续作答")
        return view(row,deviceId,true)
    }
    private fun saveProgress(actor: Actor,id: UUID,input: ProgressInput): PracticeSession {
        val row=owned(actor.id,id,true);writer(row,input.writerToken);requireVersion(input.expectedVersion,row.version)
        if(row.status!="IN_PROGRESS") conflict("SESSION_CLOSED","练习已结束")
        if(input.clientSequence<=row.acknowledgedSequence) invalid("/clientSequence")
        val count=json.readValue(row.configurationSnapshot,PracticeConfiguration::class.java).count
        val ids=input.items.map { it.itemId }
        val items=if(ids.isEmpty()) emptyList() else sql.items(id,ids)
        if(input.currentIndex !in 0 until count) invalid("/currentIndex")
        duration(row,input.durationSeconds)
        val shapes=if(items.isEmpty()) emptyMap() else sql.shapes(id,items.map { it.id!! }).associateBy { it.itemId }
        clientResults.apply(items,input,row.feedback,shapes)
        row.currentIndex=input.currentIndex;row.durationSeconds=input.durationSeconds;row.version++;row.updatedAt=clock.instant()
        row.acknowledgedSequence=input.clientSequence
        rows.updateById(row);ownership.save(id,writeState(row));activity.record(actor.id)
        return row
    }
    fun progressAck(actor: Actor,id: UUID,input: ProgressInput): ProgressAck {
        val row=saveProgress(actor,id,input)
        return ProgressAck(id,row.version,row.acknowledgedSequence,writerView(row,row.writerDeviceId))
    }
    fun processSync(actor: Actor,id: UUID,input: ProgressInput): Pair<ProgressAck,ResultView?> {
        val row=owned(actor.id,id,true)
        if(input.kind=="FINISH") return finishClient(actor,id,input,row)
        if(input.kind=="SAVE") return progressAck(actor,id,input.copy(expectedVersion=row.version)) to null
        invalid("/kind")
    }
    private fun finishClient(actor: Actor,id: UUID,input: ProgressInput,row: PracticeSession): Pair<ProgressAck,ResultView?> {
        if(row.status!="IN_PROGRESS") conflict("SESSION_CLOSED","练习已结束")
        if(json.readValue(row.configurationSnapshot,PracticeConfiguration::class.java).mode=="view") conflict("STUDY_NOT_SCORED","背题通过结束浏览完成")
        ownership.requireDrained(id,input.clientSequence);writer(row,input.writerToken);duration(row,input.durationSeconds)
        val submittedAt=input.submittedAt ?: invalid("/submittedAt")
        if(submittedAt < Instant.parse("1900-01-01T00:00:00Z") || submittedAt >= Instant.parse("2201-01-01T00:00:00Z")) invalid("/submittedAt")
        val items=sql.items(id)
        if(input.currentIndex !in items.indices) invalid("/currentIndex")
        val shapes=sql.shapes(id,items.map { it.id!! }).associateBy { it.itemId }
        clientResults.apply(items,input,row.feedback,shapes)
        val result=clientResults.result(id,items,input,shapes)
        results.insert(result)
        row.currentIndex=input.currentIndex
        row.status="SUBMITTED";row.submittedAt=submittedAt;row.updatedAt=clock.instant();row.durationSeconds=input.durationSeconds;row.autoAddWrongBook=input.autoAddWrongBook;row.version++
        row.acknowledgedSequence=input.clientSequence
        rows.updateById(row);ownership.save(id,writeState(row));activity.record(actor.id)
        val value=input.clientResult!!
        return ProgressAck(id,row.version,input.clientSequence,writerView(row,row.writerDeviceId)) to ResultView(result.id!!,id,row.version,value.totalCount,value.answeredCount,input.durationSeconds,value.objective,value.shortAnswer,emptyList(),row.submittedAt!!,"CLIENT")
    }
    private fun duration(row: PracticeSession,value: Int) {
        if(value<row.durationSeconds || value.toLong()>Duration.between(row.createdAt,clock.instant()).seconds.coerceAtLeast(0)+5) invalid("/durationSeconds")
    }
    fun result(userId: UUID,id: UUID): ResultView {
        val session=owned(userId,id);if(session.status!="SUBMITTED") conflict("RESULT_NOT_READY","练习尚未交卷")
        return resultView(session,sql.result(id) ?: missing(),views(session))
    }
    private fun resultView(session: PracticeSession,result: PracticeResult,items: List<PracticeItemView>): ResultView {
        val short=items.filter { it.question.type=="SHORT_ANSWER" }
        val rated=short.count { it.selfAssessment!=null };val answered=short.count { it.outcome=="SELF_RATED" };
        return ResultView(result.id!!,session.id!!,session.version,result.totalCount,result.answeredCount,result.durationSeconds,
            objectiveMetrics(result.objectiveCount,result.correctCount,result.wrongCount),
            SelfMetrics(short.size,answered,rated,short.count { it.selfAssessment=="CORRECT" },short.count { it.selfAssessment=="WRONG" },short.size-rated),items,session.submittedAt!!,result.resultSource)
    }
    fun assess(actor: Actor,id: UUID,itemId: UUID,input: SelfAssessmentInput): ResultView {
        val row=owned(actor.id,id,true);requireVersion(input.expectedVersion,row.version)
        if(row.status!="SUBMITTED" || input.assessment !in setOf("CORRECT","WRONG")) invalid("/assessment")
        val item=sql.items(id).firstOrNull { it.id==itemId } ?: missing()
        if(item.outcome!="SELF_RATED") invalid("/assessment","SELF_ASSESSMENT_UNAVAILABLE","只有已作答的简答题可以自评")
        item.selfAssessment=input.assessment;sql.updateAnswer(item);row.version++;row.updatedAt=clock.instant();rows.updateById(row);return result(actor.id,id)
    }
    fun cancel(actor: Actor,id: UUID,input: ExpectedVersionInput): MutationResult {
        val row=owned(actor.id,id,true);writer(row,input.writerToken);requireVersion(input.expectedVersion,row.version);if(row.status!="IN_PROGRESS") conflict("SESSION_CLOSED","练习已结束")
        ownership.requireDrained(id)
        row.status="CANCELLED";row.version++;row.updatedAt=clock.instant();rows.updateById(row);return MutationResult(id,row.version)
    }
    fun history(userId: UUID,p: PageSpec,deviceId: UUID?): Page<PracticeSummary> = Page(sql.history(userId,deviceId,p.offset,p.pageSize).map {
        val config=json.readValue(it.configurationSnapshot,PracticeConfiguration::class.java)
        PracticeSummary(it.id!!,it.bankId!!,it.status,it.version,it.durationSeconds,it.createdAt,it.submittedAt,it.writerDeviceId,it.finishSequence!=null,config.count,config.mode,config.title(it.bankName))
    },sql.historyCount(userId,deviceId),p.page,p.pageSize)
}
