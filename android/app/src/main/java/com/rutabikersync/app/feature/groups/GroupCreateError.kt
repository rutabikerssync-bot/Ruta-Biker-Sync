package com.rutabikersync.app.feature.groups

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Traduce el cuerpo de error de `POST /v1/groups` a un mensaje accionable.
 *
 * El backend responde 409 con un `error` estable y datos del conflicto
 * (R5.1 nombre, R5.2 logo). Antes la UI solo mostraba el código HTTP, así que
 * el usuario no sabía qué corregir ni que el club no se había creado.
 */
object GroupCreateError {
    const val NAME_TAKEN = "GROUP_NAME_TAKEN_IN_COUNTRY"
    const val LOGO_TAKEN = "GROUP_LOGO_TAKEN_IN_COUNTRY"

    fun message(statusCode: Int, body: JsonObject?): String {
        val error = body.text("error")
        val serverMessage = body.text("message")
        return when (error) {
            NAME_TAKEN -> {
                val conflicting = body.text("conflictingGroupName")
                val detail = serverMessage
                    ?: "Ya existe un club con nombre igual o muy similar en el país (R5.1)."
                val conflictHint = if (!conflicting.isNullOrBlank()) {
                    " Club en conflicto: «$conflicting»."
                } else {
                    ""
                }
                "⚠️ $detail$conflictHint El club no se creó; elige otro nombre."
            }
            LOGO_TAKEN -> {
                val detail = serverMessage
                    ?: "El logo es demasiado parecido al de otro club del país (R5.2)."
                "⚠️ $detail El club no se creó; usa otro logo."
            }
            else -> serverMessage?.let { "⚠️ $it" }
                ?: "⚠️ Error del servidor ($statusCode). Creación de club revertida."
        }
    }

    private fun JsonObject?.text(key: String): String? =
        (this?.get(key) as? JsonPrimitive)
            ?.takeIf { it.isString }
            ?.content
            ?.takeIf { it.isNotBlank() }
}
