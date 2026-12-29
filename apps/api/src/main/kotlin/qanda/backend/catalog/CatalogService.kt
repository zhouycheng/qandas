package qanda.backend.catalog

import com.baomidou.mybatisplus.core.conditions.query.QueryWrapper
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import qanda.backend.platform.http.*
import java.time.Instant
import java.util.UUID

@Service
@Transactional
class CatalogService(private val colleges: CollegeMapper,private val majors: MajorMapper,private val subjects: SubjectMapper,private val sql: CatalogQueries,private val directoryService: qanda.backend.catalog.api.CatalogDirectory) {
    fun collegeView(it: College)=CollegeView(it.id!!,it.name,it.code,it.status,it.version)
    fun college(id: UUID)=collegeView(colleges.selectById(id) ?: missing())
    fun major(id: UUID)=majorView(majors.selectById(id) ?: missing())
    fun majorView(it: Major)=MajorView(it.id!!,it.collegeId!!,it.name,it.code,it.status,it.version)
    fun subjectsByIds(ids: List<UUID>): List<SubjectView> = if(ids.isEmpty()) emptyList() else withCategories(subjects.selectByIds(ids).map(::subjectView))
    fun subjectView(it: Subject)=SubjectView(it.id!!,it.name,it.description,it.status,it.version)
    private fun withCategories(rows: List<SubjectView>): List<SubjectView> {
        if(rows.isEmpty()) return rows
        val groups=sql.categories(rows.map { it.id }).groupBy { it.subjectId }
        return rows.map { row -> row.copy(categories=groups[row.id].orEmpty().map { CategoryFilter(it.collegeId,it.majorId,it.grade) }) }
    }
    fun directory(collegeId: UUID?,majorId: UUID?) = DirectorySummary(colleges.selectCount(null),majors.selectCount(QueryWrapper<Major>().eq(collegeId!=null,"college_id",collegeId)))
    fun colleges(p: PageSpec,admin: Boolean,keyword: String?=null,status: String?=null): Page<CollegeView> {
        if(status!=null) activeStatus(status)
        val result=colleges.selectPage(com.baomidou.mybatisplus.extension.plugins.pagination.Page(p.page.toLong(),p.pageSize.toLong()),QueryWrapper<College>().eq(!admin,"status","ACTIVE").eq(admin && status!=null,"status",status).like(!keyword.isNullOrBlank(),"name",keyword).orderByAsc("name").orderByAsc("id"))
        return Page(result.records.map { collegeView(it) },result.total,p.page,p.pageSize)
    }
    fun majors(collegeId: UUID?,p: PageSpec,admin: Boolean,keyword: String?=null,status: String?=null): Page<MajorView> {
        if(collegeId!=null) { val college=colleges.selectById(collegeId) ?: missing();if(!admin && college.status!="ACTIVE") missing() }
        if(status!=null) activeStatus(status)
        val result=majors.selectPage(com.baomidou.mybatisplus.extension.plugins.pagination.Page(p.page.toLong(),p.pageSize.toLong()),QueryWrapper<Major>().eq(collegeId!=null,"college_id",collegeId).eq(!admin,"status","ACTIVE").eq(admin && status!=null,"status",status).like(!keyword.isNullOrBlank(),"name",keyword).orderByAsc("name").orderByAsc("id"))
        return Page(result.records.map { majorView(it) },result.total,p.page,p.pageSize)
    }
    fun subjects(p: PageSpec,keyword: String?,publicOnly: Boolean,userId: UUID?=null,includeProgress: Boolean=false,filter: CategoryFilter=CategoryFilter()): Page<SubjectView> {
        val rows=sql.subjects(keyword,publicOnly,p.offset,p.pageSize,userId,filter).map(::subjectView)
        val facts=if(rows.isNotEmpty()) sql.subjectListFacts(rows.map { it.id },userId.takeIf { includeProgress }).associateBy { it.subjectId } else emptyMap()
        return Page(withCategories(rows).map { row -> facts[row.id]?.let { row.copy(bankCount=it.bankCount,questionCount=it.questionCount,progress=qanda.backend.platform.queries.BankProgressView(it.answeredCount,it.correctCount,it.wrongCount,it.wrongBookCount)) } ?: row },sql.subjectCount(keyword,publicOnly,userId,filter),p.page,p.pageSize)
    }
    fun subject(id: UUID,publicOnly: Boolean,userId: UUID?=null,includeProgress: Boolean=false,filter: CategoryFilter=CategoryFilter()): SubjectView {
        val subject=(if(publicOnly) sql.publishedSubject(id,userId,filter) else subjects.selectById(id)) ?: missing()
        val row=withCategories(listOf(subjectView(subject))).single()
        val facts=if(userId!=null && includeProgress) sql.subjectListFacts(listOf(id),userId).firstOrNull() else null
        return facts?.let { row.copy(bankCount=it.bankCount,questionCount=it.questionCount,progress=qanda.backend.platform.queries.BankProgressView(it.answeredCount,it.correctCount,it.wrongCount,it.wrongBookCount)) } ?: row
    }
    fun college(id: UUID?,input: CollegeInput): MutationResult {
        val row=id?.let { sql.lockCollege(it) ?: missing() } ?: College().apply { this.id=UUID.randomUUID() }
        if(id!=null) requireVersion(input.expectedVersion ?: invalid("/expectedVersion"),row.version)
        row.name=name(input.name,80);row.code=name(input.code,40);row.status=activeStatus(input.status);row.updatedAt=Instant.now()
        if(id==null) colleges.insert(row) else { row.version++;colleges.updateById(row) }
        return MutationResult(row.id!!,row.version)
    }
    fun major(id: UUID?,input: MajorInput): MutationResult {
        if(colleges.selectById(input.collegeId)?.status!="ACTIVE") invalid("/collegeId")
        val row=id?.let { sql.lockMajor(it) ?: missing() } ?: Major().apply { this.id=UUID.randomUUID();collegeId=input.collegeId }
        if(id!=null) { requireVersion(input.expectedVersion ?: invalid("/expectedVersion"),row.version);if(row.collegeId!=input.collegeId) invalid("/collegeId","IMMUTABLE_PARENT","专业所属学院不可变更") }
        row.name=name(input.name,80);row.code=name(input.code,40);row.status=activeStatus(input.status);row.updatedAt=Instant.now()
        if(id==null) majors.insert(row) else { row.version++;majors.updateById(row) }
        return MutationResult(row.id!!,row.version)
    }
    fun deleteSubject(id: UUID, expectedVersion: Long): MutationResult {
        val row = sql.lockSubject(id) ?: missing()
        requireVersion(expectedVersion, row.version)
        if (row.status != "INACTIVE") conflict("SUBJECT_ACTIVE", "请先停用课程并保存，再删除课程")
        sql.markSubjectDeleted(id)
        return MutationResult(id, row.version + 1)
    }
    fun subject(id: UUID?,input: SubjectInput): MutationResult {
        val row=id?.let { sql.lockSubject(it) ?: missing() } ?: Subject().apply { this.id=UUID.randomUUID() }
        if(id!=null) requireVersion(input.expectedVersion ?: invalid("/expectedVersion"),row.version)
        row.name=name(input.name);row.description=text(input.description,2000);row.status=activeStatus(input.status);row.updatedAt=Instant.now()
        if(id==null) subjects.insert(row) else { row.version++;subjects.updateById(row) }
        input.categories?.let { groups ->
            if(groups.size>100) invalid("/categories")
            val normalized=groups.map {
                it.validate(directoryService)
                if(it==CategoryFilter()) invalid("/categories")
                if(it.majorId!=null) it.copy(collegeId=null) else it
            }
            if(normalized.distinct().size!=normalized.size) invalid("/categories")
            sql.clearCategories(row.id!!)
            normalized.forEach { sql.addCategory(row.id!!,it) }
        }
        return MutationResult(row.id!!,row.version)
    }
}
