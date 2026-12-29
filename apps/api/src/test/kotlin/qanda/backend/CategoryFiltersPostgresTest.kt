package qanda.backend

import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test
import java.util.UUID

class CategoryFiltersPostgresTest : PostgresFixture() {
    @Test fun `classification conjunction stays within one row and generic banks match every selection`() {
        fun directory(): Pair<UUID,UUID> {
            val college=id(call("POST","/admin/colleges",mapOf("name" to "分类"+UUID.randomUUID(),"code" to UUID.randomUUID().toString())))
            val major=id(call("POST","/admin/majors",mapOf("collegeId" to college,"name" to "专业","code" to "M")))
            return college to major
        }
        val a=directory();val b=directory()
        val categorized=fixture(listOf(mapOf("majorId" to a.second,"grade" to 1),mapOf("majorId" to b.second,"grade" to 2)))
        val generic=fixture()
        fun count(bank: Fixture,query: String)=call("GET","/question-banks?subjectId="+bank.subject+query,token=null)["total"].asInt()
        val selection="&collegeId=${a.first}&majorId=${a.second}"
        for(query in listOf("", "&collegeId=${a.first}", "&grade=1", "&collegeId=${a.first}&grade=1",
            selection, "${selection}&grade=2", "&majorId=${b.second}&grade=1")) {
            assertEquals(0,count(categorized,query),query)
            assertEquals(1,count(generic,query),query)
        }
        assertEquals(1,count(categorized,"${selection}&grade=1"))
        assertEquals(1,count(categorized,"&majorId=${b.second}&grade=2"))
        call("GET","/question-banks?collegeId=${a.first}&majorId=${b.second}",token=null,status=422)
        assertEquals(1,count(generic,"&collegeId="+a.first+"&majorId="+a.second+"&grade=5"))
        val course=call("GET","/admin/subjects/${generic.subject}")
        call("PUT","/admin/subjects/${generic.subject}",mapOf("name" to course["name"].asText(),"expectedVersion" to course["version"].asLong(),"categories" to listOf(mapOf("collegeId" to a.first))))
        assertEquals(0,count(generic,""))
        assertEquals(0,count(generic,"&grade=4"))
        assertEquals(1,count(generic,"&collegeId=${a.first}"))
        assertEquals(1,count(generic,"${selection}&grade=5"))
        assertEquals(1,count(generic,"&majorId="+a.second))
        assertEquals(0,count(generic,"&majorId="+b.second))
        val grades=fixture(listOf(mapOf("grade" to 3),mapOf("grade" to 4)))
        assertEquals(0,count(grades,selection))
        assertEquals(1,count(grades,"&grade=3"))
        assertEquals(1,count(grades,"${selection}&grade=4"))
        assertEquals(0,count(grades,"${selection}&grade=2"))
        val user=student()
        assertEquals(categorized.bank.toString(),call("GET","/question-banks/"+categorized.bank,token=user.token)["id"].asText())
        assertFalse(call("GET","/me",token=user.token).has("profileSetupSeen"))
        call("GET","/subjects?collegeId="+UUID.randomUUID(),token=null,status=422)
        call("GET","/subjects?grade=6",token=null,status=422)
    }

    @Test fun `legacy classifications do not split a subject's public catalog`() {
        val first=fixture()
        val subject=first.subject
        val second=id(call("POST","/admin/question-banks",mapOf("subjectId" to subject,"name" to "第二题库")))
        call("POST","/admin/questions",question(second,"TRUE_FALSE"))
        val bankPath="/admin/question-banks/$second"
        call("PUT","$bankPath/publication",mapOf("expectedVersion" to call("GET",bankPath)["version"].asLong(),"status" to "PUBLISHED"))
        jdbc.update("INSERT INTO bank_category(id,bank_id,grade) VALUES(gen_random_uuid(),?,1),(gen_random_uuid(),?,2)",first.bank,second)
        val subjectPath="/admin/subjects/$subject"
        val initial=call("GET",subjectPath)
        assertTrue(initial["categories"].isEmpty)
        fun banks(grade: Int)=call("GET","/question-banks?subjectId=$subject&grade=$grade",token=null)["items"].map { it["id"].asText() }.toSet()
        val both=setOf(first.bank.toString(),second.toString())
        assertEquals(both,banks(3))
        val majorCollege=id(call("POST","/admin/colleges",mapOf("name" to "院"+UUID.randomUUID(),"code" to UUID.randomUUID().toString())))
        val major=id(call("POST","/admin/majors",mapOf("name" to "专业","collegeId" to majorCollege,"code" to "M")))
        val update=mapOf("name" to initial["name"].asText(),"expectedVersion" to initial["version"].asLong(),"categories" to listOf(mapOf("majorId" to major,"grade" to 1)))
        call("PUT",subjectPath,update)
        call("PUT",subjectPath,update,status=409)
        call("PUT",bankPath,mapOf("subjectId" to subject,"name" to "第二题库","expectedVersion" to call("GET",bankPath)["version"].asLong(),"categories" to listOf(mapOf("grade" to 4))))
        assertEquals(major.toString(),call("GET",subjectPath)["categories"][0]["majorId"].asText())
        val term=initial["name"].asText()
        val listing=call("GET","/subjects?keyword=$term&majorId=$major&grade=1",token=null)
        assertEquals(1,listing["total"].asInt())
        assertEquals(2,listing["items"][0]["bankCount"].asInt())
        assertEquals(5,listing["items"][0]["questionCount"].asInt())
        assertEquals(0,call("GET","/subjects?keyword=$term&grade=2",token=null)["total"].asInt())
        assertEquals(0,call("GET","/subjects?keyword=$term",token=null)["total"].asInt())
        assertEquals(0,call("GET","/subjects?keyword=$term&grade=1",token=null)["total"].asInt())
        fun search(query: String)=call("GET","/search?keyword=第二题库&kind=BANK$query",token=null)["items"].map { it["id"].asText() }
        assertTrue(second.toString() in search("&majorId=$major&grade=1"))
        for(query in listOf("", "&grade=1", "&majorId=$major", "&majorId=$major&grade=2")) {
            assertFalse(second.toString() in search(query))
        }
        assertTrue(banks(1).isEmpty())
        assertTrue(banks(2).isEmpty())
        assertEquals(0,call("GET","/question-banks?subjectId=$subject&majorId=$major",token=null)["total"].asInt())
        val matching=call("GET","/question-banks?subjectId=$subject&majorId=$major&grade=1",token=null)
        assertEquals(both,matching["items"].map { it["id"].asText() }.toSet())
        assertEquals(2,matching["total"].asInt())
        call("GET","/subjects/$subject?grade=1",token=null,status=404)
        call("GET","/subjects/$subject?grade=2",token=null,status=404)
        assertEquals(subject.toString(),call("GET","/subjects/$subject",token=null)["id"].asText())
        assertEquals(second.toString(),call("GET","/question-banks/$second",token=null)["id"].asText())
    }
}
