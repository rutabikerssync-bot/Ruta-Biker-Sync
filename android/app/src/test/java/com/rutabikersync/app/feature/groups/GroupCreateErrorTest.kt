package com.rutabikersync.app.feature.groups

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Mensajes accionables para los 409 de creación de club (R5.1 / R5.2). */
class GroupCreateErrorTest {

    private fun body(vararg pairs: Pair<String, String>): JsonObject = buildJsonObject {
        pairs.forEach { (key, value) -> put(key, value) }
    }

    @Test
    fun `nombre tomado muestra el club en conflicto y avisa que no se creo`() {
        val message = GroupCreateError.message(
            409,
            body(
                "error" to GroupCreateError.NAME_TAKEN,
                "message" to "Ya existe un grupo con nombre igual o muy similar en VE (RULES R5.1)",
                "conflictingGroupName" to "Los Halcones"
            )
        )
        assertTrue(message.contains("Los Halcones"))
        assertTrue(message.contains("no se creó"))
        assertFalse(message.contains("Error del servidor (409)"))
    }

    @Test
    fun `nombre tomado sin club informado usa un mensaje accionable`() {
        val message = GroupCreateError.message(
            409,
            body("error" to GroupCreateError.NAME_TAKEN)
        )
        assertTrue(message.contains("nombre"))
        assertTrue(message.contains("no se creó"))
    }

    @Test
    fun `logo tomado indica el problema y que el club no se creo`() {
        val message = GroupCreateError.message(
            409,
            body(
                "error" to GroupCreateError.LOGO_TAKEN,
                "message" to "El logo es demasiado similar (distancia Hamming=3) a otro grupo registrado en VE (RULES R5.2)"
            )
        )
        assertTrue(message.contains("Hamming=3"))
        assertTrue(message.contains("no se creó"))
        assertTrue(message.contains("logo"))
    }

    @Test
    fun `un error desconocido conserva el mensaje del servidor`() {
        val message = GroupCreateError.message(
            403,
            body(
                "error" to "LEADER_REQUIRED",
                "message" to "Solo una cuenta Líder activa puede crear grupos"
            )
        )
        assertTrue(message.contains("Solo una cuenta Líder activa"))
    }

    @Test
    fun `sin cuerpo cae al mensaje generico con el codigo`() {
        val message = GroupCreateError.message(500, null)
        assertTrue(message.contains("500"))
        assertTrue(message.contains("Creación de club revertida"))
    }

    @Test
    fun `un campo no textual no rompe el parseo`() {
        val message = GroupCreateError.message(
            409,
            buildJsonObject {
                put("error", GroupCreateError.NAME_TAKEN)
                put("conflictingGroupName", 42)
            }
        )
        assertTrue(message.contains("no se creó"))
    }
}
