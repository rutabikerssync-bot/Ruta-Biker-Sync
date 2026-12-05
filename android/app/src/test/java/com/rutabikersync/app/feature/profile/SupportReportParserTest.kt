package com.rutabikersync.app.feature.profile

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SupportReportParserTest {

    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun `parseSupportReports extrae reportes con respuestas oficiales y tolera tipos inesperados`() {
        val raw = """
            {
              "reports": [
                {
                  "id": "rep-1",
                  "subject": "Audio PTT",
                  "message": "Se corta en túnel",
                  "status": "resolved",
                  "admin_reply": "Ajustado buffer en 0.2.8",
                  "replied_at": "2026-12-05T01:00:00Z",
                  "created_at": "2026-12-05T00:10:00Z"
                },
                {
                  "id": "rep-2",
                  "subject": "Mapa offline",
                  "message": "Funciona bien",
                  "status": "open",
                  "admin_reply": "   "
                },
                {
                  "id": {"unexpected": true},
                  "subject": "Debe ignorarse sin lanzar excepcion"
                },
                {
                  "id": "rep-3",
                  "subject": ["not-a-primitive"],
                  "message": "Mensaje seguro",
                  "status": {"nested": "bad"}
                }
              ]
            }
        """.trimIndent()

        val parsed = parseSupportReports(json.parseToJsonElement(raw).jsonObject)
        assertEquals(3, parsed.size)

        assertEquals("rep-1", parsed[0].id)
        assertEquals("resolved", parsed[0].status)
        assertEquals("Ajustado buffer en 0.2.8", parsed[0].adminReply)

        assertEquals("rep-2", parsed[1].id)
        assertNull("Blank admin_reply must normalize to null", parsed[1].adminReply)

        assertEquals("rep-3", parsed[2].id)
        assertEquals("", parsed[2].subject)
        assertEquals("open", parsed[2].status)
    }

    @Test
    fun `parseSupportReports retorna lista vacia cuando reports es nulo o ausente`() {
        assertTrue(parseSupportReports(null).isEmpty())
        assertTrue(parseSupportReports(json.parseToJsonElement("{}").jsonObject).isEmpty())
    }
}
