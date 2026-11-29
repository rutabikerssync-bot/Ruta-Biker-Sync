package com.rutabikersync.app.core.moderation

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.text.Normalizer

/**
 * Filtro preventivo de contenido objetable para UGC (Google Play UGC & LOPNNA).
 * Normaliza acentos y leetspeak básico antes de evaluar o censurar términos prohibidos.
 */
object UgcModerationFilter {

    private val blockedTerms = listOf(
        "puta", "puto", "marico", "marica", "cabron", "pendejo", "verga", "coño", "cono",
        "hijueputa", "gonorrea", "malparido", "imbecil", "estupido", "idiota",
        "nazi", "hitler", "porn", "porno", "xxx", "sexo", "violacion", "violar",
        "matar", "te voy a matar", "asesinar", "secuestrar", "suicidio",
        "fuck", "bitch", "shit", "asshole", "nigger", "faggot", "rape", "kill you"
    )

    private fun normalize(input: String): String {
        val decomposed = Normalizer.normalize(input, Normalizer.Form.NFD)
        val noDiacritics = decomposed.replace(Regex("\\p{InCombiningDiacriticalMarks}+"), "")
        return noDiacritics
            .lowercase()
            .replace(Regex("[@4]"), "a")
            .replace('3', 'e')
            .replace(Regex("[1!|]"), "i")
            .replace('0', 'o')
            .replace(Regex("[$5]"), "s")
            .replace(Regex("\\s+"), " ")
            .trim()
    }

    fun containsObjectionableContent(text: String?): Boolean {
        if (text.isNullOrBlank()) return false
        val normalized = normalize(text)
        if (normalized.isBlank()) return false
        return blockedTerms.any { term ->
            val escaped = Regex.escape(term)
            Regex("(^|[^a-z0-9])$escaped([^a-z0-9]|$)").containsMatchIn(normalized)
        }
    }

    fun censorObjectionableContent(text: String): String {
        if (text.isBlank()) return text
        var result = text
        for (term in blockedTerms) {
            val escaped = Regex.escape(term)
            val pattern = Regex("(?i)(^|[^\\p{L}0-9])$escaped([^\\p{L}0-9]|$)")
            result = pattern.replace(result) { match ->
                val prefix = match.groupValues[1]
                val suffix = match.groupValues[2]
                "$prefix***$suffix"
            }
        }
        return result
    }
}

/**
 * Almacén persistente de usuarios bloqueados por el piloto (diferenciado de silenciar audio local).
 * Los usuarios bloqueados dejan de mostrarse en chat táctico y alertas sociales.
 */
object BlockedUsersStore {
    private const val PREFS_NAME = "rbs_blocked_users_prefs"
    private const val KEY_BLOCKED_IDS = "blocked_user_keys_v1"

    @Volatile
    private var appContext: Context? = null

    private val _blockedKeys = MutableStateFlow<Set<String>>(emptySet())
    val blockedKeys: StateFlow<Set<String>> = _blockedKeys.asStateFlow()

    fun initialize(context: Context) {
        appContext = context.applicationContext
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        _blockedKeys.value = prefs.getStringSet(KEY_BLOCKED_IDS, emptySet())?.toSet() ?: emptySet()
    }

    fun blockUser(userKey: String) {
        if (userKey.isBlank()) return
        val updated = (_blockedKeys.value + userKey.trim()).toSet()
        _blockedKeys.value = updated
        persist(updated)
    }

    fun unblockUser(userKey: String) {
        if (userKey.isBlank()) return
        val updated = (_blockedKeys.value - userKey.trim()).toSet()
        _blockedKeys.value = updated
        persist(updated)
    }

    fun isBlocked(userKey: String?): Boolean {
        if (userKey.isNullOrBlank()) return false
        return _blockedKeys.value.contains(userKey.trim())
    }

    fun clearAll() {
        _blockedKeys.value = emptySet()
        persist(emptySet())
    }

    private fun persist(keys: Set<String>) {
        appContext?.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            ?.edit()
            ?.putStringSet(KEY_BLOCKED_IDS, keys)
            ?.apply()
    }
}
