package qanda.backend

import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test
import java.awt.image.BufferedImage
import java.io.ByteArrayOutputStream
import java.nio.file.Files
import java.time.Instant
import java.util.Base64
import java.util.concurrent.TimeUnit
import javax.imageio.ImageIO

class MiniappAnnouncementsPostgresTest : PostgresFixture() {
    @Test fun `miniapp reads visible announcements and community image with a resumable practice`() {
        val owner = student()
        val other = student()
        val course = fixture()
        createPractice(owner, course)
        val notices = mutableListOf<java.util.UUID>()
        val group = call("GET", "/community/group", token = null)
        val image = ByteArrayOutputStream().also { ImageIO.write(BufferedImage(32, 32, BufferedImage.TYPE_INT_RGB), "png", it) }
        try {
            call("PUT", "/admin/community/group", mapOf(
                "expectedVersion" to group["version"].asLong(), "expiresAt" to Instant.now().plusSeconds(3600),
                "image" to "data:image/png;base64," + Base64.getEncoder().encodeToString(image.toByteArray())
            ))
            for (i in 0..22) {
                notices += id(call("POST", "/admin/announcements", mapOf(
                    "title" to "复习公告 $i", "summary" to "课程安排", "body" to "第 $i 篇正文",
                    "status" to "PUBLISHED", "pinned" to (i == 0), "showCommunityGroup" to (i == 0),
                    "audience" to "SELECTED", "userIds" to listOf(if (i == 22) other.id else owner.id)
                )))
            }
            val report = evidenceDir.resolve("miniapp-announcements.json")
            Files.createDirectories(report.parent)
            val builder = ProcessBuilder("node", "../miniapp/tests/live-announcements.cjs").redirectErrorStream(true).redirectOutput(report.toFile())
            builder.environment().putAll(mapOf(
                "QANDA_TEST_URL" to "http://127.0.0.1:$port", "QANDA_TEST_USER_ID" to owner.id.toString(),
                "QANDA_TEST_TOKEN" to owner.token, "QANDA_TEST_BANK_ID" to course.bank.toString(),
                "QANDA_TEST_NOTICE" to notices.first().toString(), "QANDA_TEST_OTHER_NOTICE" to notices.last().toString()
            ))
            val process = builder.start()
            if (!process.waitFor(60, TimeUnit.SECONDS)) { process.destroyForcibly(); fail<Unit>("小程序公告联调超时") }
            assertEquals(0, process.exitValue(), Files.readString(report))
            assertTrue(json.readTree(Files.readString(report))["passed"].asBoolean())
        } finally {
            notices.forEach { call("DELETE", "/admin/announcements/$it?expectedVersion=1") }
            jdbc.update("UPDATE community_group SET expires_at=now()-interval '1 minute' WHERE id=1")
        }
    }
}
