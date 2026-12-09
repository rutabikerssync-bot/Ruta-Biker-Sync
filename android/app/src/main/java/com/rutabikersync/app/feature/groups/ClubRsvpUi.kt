package com.rutabikersync.app.feature.groups

import com.rutabikersync.app.core.clubroutes.ClubRouteEntity
import java.time.Duration
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException
import java.util.Locale

/**
 * Lógica pura de la UI de RSVP de rutas de club (Fase 5 · Hito 3).
 *
 * Sin dependencias de Compose ni de Android: así el cableado del banner y las
 * reglas de estado se verifican con tests JVM, igual que el outbox.
 */
enum class RsvpAction(val statusPayload: String, val label: String) {
    CONFIRM("confirmed", "Asistiré"),
    NO_GO("no_go", "No iré"),
    EN_ROUTE("en_route", "En ruta"),
    HOME("home", "Llegué a destino")
}

object ClubRsvpUi {

    const val STATUS_CONFIRMED = "confirmed"
    const val STATUS_HOME = "home"
    const val STATUS_NO_GO = "no_go"
    const val STATUS_EN_ROUTE = "en_route"
    const val STATUS_PENDING = "pending"

    /** Los tres estados que el backend acepta en POST /v1/routes/:id/rsvp. */
    val rsvpStatuses: List<String> = listOf(STATUS_CONFIRMED, STATUS_HOME, STATUS_NO_GO)

    fun statusLabel(status: String): String = when (status) {
        STATUS_CONFIRMED -> "Asistiré"
        STATUS_HOME -> "En casa"
        STATUS_NO_GO -> "No iré"
        STATUS_EN_ROUTE -> "En ruta"
        else -> status.replace('_', ' ').trim().ifEmpty { "Sin responder" }
    }

    fun isAnswered(status: String?): Boolean = !status.isNullOrBlank()

    /**
     * Mensaje efectivo del banner de club. Un RSVP pendiente tiene prioridad
     * sobre el health: es lo que el piloto debe ver justo al volver la red.
     */
    fun bannerMessage(statusBanner: String?, rsvpPendingCount: Int): String? =
        if (rsvpPendingCount > 0) "⏳ Pendiente de sincronizar ($rsvpPendingCount RSVP)"
        else statusBanner

    /** El banner pendiente se pinta en ámbar (advertencia), no en verde. */
    fun isPendingBanner(message: String?): Boolean =
        message?.startsWith("⏳ Pendiente de sincronizar") == true

    /**
     * Última intención gana, la misma regla del outbox. Tras un RSVP local la
     * fila se pinta de inmediato aunque la red esté caída.
     */
    fun resolveRouteStatus(current: String?, requested: String?): String? =
        requested ?: current

    /** Subtítulo de la fila: hora de inicio y respuesta local, si la hay. */
    fun routeSubtitle(startsAt: String?, status: String?): String {
        val parts = mutableListOf<String>()
        startsAt?.takeIf { it.isNotBlank() }?.let { parts += "Inicio: $it" }
        if (isAnswered(status)) parts += statusLabel(status!!)
        return parts.joinToString(" · ").ifEmpty { "Sin respuesta" }
    }

    fun parseRouteInstant(startsAt: String?): Instant? {
        if (startsAt.isNullOrBlank()) return null
        return try {
            Instant.parse(startsAt)
        } catch (_: DateTimeParseException) {
            try {
                OffsetDateTime.parse(startsAt).toInstant()
            } catch (_: Exception) {
                null
            }
        }
    }

    /** Vigencia máxima de una rodada activa/en retorno sin completarse desde su último evento. */
    const val ACTIVE_ROUTE_MAX_AGE_HOURS: Long = 12L

    /** Ventana de tolerancia tras startsAt para que miembros confirmen antes de "Iniciar Ruta". */
    const val PRE_START_GRACE_HOURS: Long = 2L

    /**
     * Determina si una rodada sigue en curso (ida iniciada, en destino o en retorno),
     * todavía no ha sido completada y su último evento de vida está dentro del TTL de 12 h.
     */
    fun isRouteInProgress(
        route: ClubRouteEntity,
        now: Instant = Instant.now()
    ): Boolean {
        if (route.status != "published") return false
        if (route.outboundStartedAt.isNullOrBlank()) return false
        if (!route.completedAt.isNullOrBlank()) return false

        val latestActivity = listOfNotNull(
            parseRouteInstant(route.returnStartedAt),
            parseRouteInstant(route.destinationReachedAt),
            parseRouteInstant(route.outboundStartedAt),
            parseRouteInstant(route.startsAt)
        ).maxOrNull() ?: return false

        val expiresAt = latestActivity.plus(Duration.ofHours(ACTIVE_ROUTE_MAX_AGE_HOURS))
        return !expiresAt.isBefore(now)
    }

    /**
     * Selecciona la rodada vigente del club de forma determinista:
     * 1. Prioridad 1: rodada activa no completada dentro del TTL de 12 h (ida, destino o
     *    retorno), aunque `startsAt` ya haya pasado. Si hubiera más de una activa, gana
     *    la más reciente.
     * 2. Prioridad 2: próxima rodada publicada y futura (`startsAt > now`), ordenada
     *    por `startsAt` ascendente. Al completarse la activa vuelve automáticamente
     *    a la próxima futura.
     */
    fun nextRoute(
        routes: List<ClubRouteEntity>,
        now: Instant = Instant.now()
    ): ClubRouteEntity? {
        val active = routes
            .asSequence()
            .filter { isRouteInProgress(it, now) }
            .maxByOrNull { route ->
                parseRouteInstant(route.returnStartedAt)
                    ?: parseRouteInstant(route.outboundStartedAt)
                    ?: parseRouteInstant(route.startsAt)
                    ?: Instant.EPOCH
            }
        if (active != null) return active

        val preStartCutoff = now.minus(Duration.ofHours(PRE_START_GRACE_HOURS))
        return routes
            .asSequence()
            .filter { it.status == "published" && it.completedAt.isNullOrBlank() }
            .mapNotNull { route ->
                val start = parseRouteInstant(route.startsAt) ?: return@mapNotNull null
                if (start.isAfter(preStartCutoff)) route to start else null
            }
            .minByOrNull { it.second }
            ?.first
    }

    fun formatRouteDateTime(
        startsAt: String?,
        full: Boolean = true,
        locale: Locale = Locale.getDefault(),
        zoneId: ZoneId = ZoneId.systemDefault()
    ): String {
        val instant = parseRouteInstant(startsAt) ?: return startsAt?.takeIf { it.isNotBlank() } ?: "Sin hora"
        val pattern = if (full) "EEE dd MMM yyyy, HH:mm" else "dd MMM, HH:mm"
        return try {
            DateTimeFormatter.ofPattern(pattern, locale).withZone(zoneId).format(instant)
        } catch (_: Exception) {
            startsAt ?: "Sin hora"
        }
    }

    fun descriptionSnippet(description: String?, maxChars: Int = 90): String? {
        val text = sanitizeDescription(description) ?: return null
        return if (text.length <= maxChars) text else text.take(maxChars).trimEnd() + "…"
    }

    /**
     * Formatea una fecha ISO de rodada en hora local legible (sin "--:--").
     * Devuelve `null` si el valor es nulo, vacío o no parseable.
     */
    fun formatRideDate(
        iso: String?,
        locale: Locale = Locale.getDefault(),
        zoneId: ZoneId = ZoneId.systemDefault()
    ): String? {
        if (parseRouteInstant(iso) == null) return null
        return formatRouteDateTime(iso, full = false, locale = locale, zoneId = zoneId)
    }

    /** Oculta "0.0 km · 0 min" cuando el backend no envía distancia ni duración estimada. */
    fun shouldShowDistanceTime(distanceKm: Double, estimatedMinutes: Int): Boolean =
        distanceKm > 0.0 || estimatedMinutes > 0

    /**
     * Defensa en profundidad para descripciones: devuelve `null` si es nula, vacía
     * o el string literal `"null"` proveniente de caché previa.
     */
    fun sanitizeDescription(desc: String?): String? {
        val trimmed = desc?.trim()
        if (trimmed.isNullOrEmpty() || trimmed.equals("null", ignoreCase = true)) return null
        return trimmed
    }

    /**
     * Acciones RSVP disponibles según estado actual y hora de salida.
     * Umbral lean: "En ruta" se habilita desde 1 hora antes de [startsAt]
     * (o inmediatamente si no hay hora parseable), para permitir marcarse
     * en preparación sin esperar la hora exacta.
     */
    fun getAvailableRsvpActions(
        currentStatus: String?,
        startsAt: String?,
        now: Instant = Instant.now()
    ): List<RsvpAction> {
        val normalized = currentStatus?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }
        val startInstant = parseRouteInstant(startsAt)
        return when (normalized) {
            null, STATUS_PENDING -> listOf(RsvpAction.CONFIRM, RsvpAction.NO_GO)
            STATUS_CONFIRMED -> {
                val threshold = startInstant?.minusSeconds(3600) ?: now
                if (!now.isBefore(threshold)) listOf(RsvpAction.EN_ROUTE) else emptyList()
            }
            STATUS_EN_ROUTE -> listOf(RsvpAction.HOME)
            STATUS_HOME -> emptyList()
            else -> emptyList()
        }
    }
}
