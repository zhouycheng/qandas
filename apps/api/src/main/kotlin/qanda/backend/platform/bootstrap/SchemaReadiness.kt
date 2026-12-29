package qanda.backend.platform.bootstrap

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.beans.factory.InitializingBean
import org.springframework.context.annotation.DependsOn
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RestController
import qanda.backend.platform.persistence.SystemMapper

@Configuration
@ConditionalOnProperty(name=["qanda.backend.schema-command"],havingValue="false",matchIfMissing=true)
class SchemaReadiness {
    @Bean @DependsOn("backendSafety","validateProductionProviders")
    fun databaseReady(sql: SystemMapper,env: org.springframework.core.env.Environment,jdbc: org.springframework.jdbc.core.JdbcTemplate)=InitializingBean {
        val ready=if(env.getProperty("qanda.backend.role")=="monitor") jdbc.queryForObject("SELECT count(include_in_statistics) FROM monitoring_student WHERE false",Long::class.java)==0L else sql.ready() && jdbc.queryForObject("SELECT count(result_source)+count(document_count) FROM practice_result WHERE false",Long::class.java)==0L && jdbc.queryForObject("SELECT count(payload_bytes) FROM sync_command WHERE false",Long::class.java)==0L
        val payloadReady=ready && (env.getProperty("qanda.backend.role") == "monitor" || jdbc.queryForObject("SELECT NOT attnotnull FROM pg_attribute WHERE attrelid='sync_command'::regclass AND attname='payload_json'",Boolean::class.java)==true)
        val feedbackReady=payloadReady && (env.getProperty("qanda.backend.role") == "monitor" || jdbc.queryForObject("SELECT (SELECT count(read_version) FROM question_feedback WHERE false)+(SELECT count(read_version) FROM course_request WHERE false)",Long::class.java)==0L)
        val confirmationReady=feedbackReady && (env.getProperty("qanda.backend.role") == "monitor" || jdbc.queryForObject("SELECT count(confirmed_at) FROM practice_item WHERE false",Long::class.java)==0L)
        val preferencesReady=confirmationReady && (env.getProperty("qanda.backend.role") == "monitor" || jdbc.queryForObject("SELECT (SELECT count(version) FROM user_settings WHERE false)+(SELECT count(exam_date) FROM user_exam_countdown WHERE false)+(SELECT count(is_default) FROM user_practice_preset WHERE false)",Long::class.java)==0L)
        val writerReady=preferencesReady && (env.getProperty("qanda.backend.role")=="monitor" || jdbc.queryForObject("SELECT count(writer_epoch+CASE WHEN writer_sealed THEN 1 ELSE 0 END) FROM practice_sync_state WHERE takeover_id IS NULL AND takeover_device_id IS NULL AND takeover_expires_at IS NULL AND takeover_state IS NULL AND false",Long::class.java)==0L)
        val snapshotReady=writerReady && (env.getProperty("qanda.backend.role")=="monitor" || jdbc.queryForObject(
            "SELECT NOT EXISTS(SELECT b.deleted_at,b.display_order,c.deleted_at,s.bank_name,i.issued_version,i.issued_status,i.issued_chapter_id FROM question_bank b,subject c,practice_session s,practice_item i WHERE false)",Boolean::class.java)==true)
        check(snapshotReady) { "数据库结构未就绪，请按README运行db-init初始化开发库" }
    }
}
data class HealthView(val status: String="UP",val version: String="1.0.0")
@RestController
class HealthController {
    @GetMapping("/api/v1/health",produces=["application/json"]) fun health()=HealthView()
}
