package com.rutabikersync.app.core.clubroutes

import android.content.Context
import androidx.room.withTransaction
import com.rutabikersync.app.core.gamification.AppDatabase
import com.rutabikersync.app.core.network.ClubApiClient
import java.time.Instant
import java.time.OffsetDateTime
import java.time.format.DateTimeParseException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.JsonNull

/** Vista ya resuelta para la UI: filas visibles + resumen + ámbito. */
data class RsvpView(
    val rsvps: List<RsvpEntity>,
    val summary: RsvpSummaryEntity?
) {
    val scope: String get() = summary?.scope ?: "member"
}

private fun JsonElement?.asText(): String? {
    if (this == null || this is JsonNull) return null
    return (this as? JsonPrimitive)?.content?.takeIf { it.isNotBlank() }
}

private fun JsonElement?.asInt(): Int =
    (this as? JsonPrimitive)?.content?.toIntOrNull() ?: 0

private fun JsonElement?.asNullableText(): String? {
    if (this == null || this is JsonNull) return null
    return (this as? JsonPrimitive)?.content?.takeIf { it.isNotBlank() }
}

/**
 * Repositorio cache-first de rutas y RSVP (Fase 5 · Hito 2).
 *
 * - Lee Room/DataStore primero: la pantalla pinta sin red.
 * - Refresca en segundo plano y reemplaza la caché solo si la respuesta es válida.
 * - Las mutaciones entran al outbox, nunca directamente a la red.
 */
class ClubRoutesRepository(
    private val api: ClubApiClient,
    private val routeDao: ClubRouteDao,
    private val outboxDao: RsvpOutboxDao,
    private val context: Context? = null,
    private val lifecycleDao: RideLifecycleOutboxDao? = null,
    private val database: AppDatabase? = null
) {

    private val _pendingCount = MutableStateFlow(0)
    /** Nº de RSVP pendientes de sincronizar; alimenta el banner de la UI. */
    val pendingCount: StateFlow<Int> = _pendingCount.asStateFlow()

    private val _lifecyclePendingCount = MutableStateFlow(0)
    /** Nº de transiciones de ciclo pendientes de ACK. */
    val lifecyclePendingCount: StateFlow<Int> = _lifecyclePendingCount.asStateFlow()

    private val lifecycleCoordinator: RideLifecycleOutboxCoordinator? by lazy {
        val dao = lifecycleDao ?: return@lazy null
        RideLifecycleOutboxCoordinator(
            dao = dao,
            transport = object : RideLifecycleTransport {
                override suspend fun send(
                    routeId: String,
                    event: RideLifecycleTransition
                ): RideLifecycleSendResult {
                    val result = when (event) {
                        RideLifecycleTransition.START_OUTBOUND -> api.startClubRoute(routeId)
                        RideLifecycleTransition.ARRIVE -> api.postRouteArrival(routeId)
                        RideLifecycleTransition.ARRIVE_DESTINATION -> api.arriveDestination(routeId)
                        RideLifecycleTransition.START_RETURN -> api.startReturnRoute(routeId)
                        RideLifecycleTransition.COMPLETE_RIDE -> api.completeRoute(routeId)
                    }
                    return RideLifecycleHttpMapper.fromResult(result)
                }
            },
            scheduleWorker = { context?.let { RideLifecycleOutboxWorker.schedule(it) } }
        )
    }

    suspend fun refreshPendingCount() {
        _pendingCount.value = outboxDao.pendingCount()
        lifecycleDao?.let { _lifecyclePendingCount.value = it.pendingCount() }
    }

    /** Solicita una transición de ciclo sin mutar estado local antes del ACK. */
    suspend fun requestRideLifecycle(
        routeId: String,
        event: RideLifecycleTransition
    ): RideLifecycleRequestResult {
        val coordinator = requireNotNull(lifecycleCoordinator) {
            "ClubRoutesRepository requiere RideLifecycleOutboxDao para transiciones de ciclo"
        }
        val result = coordinator.request(routeId, event)
        refreshPendingCount()
        return result
    }

    /** Caché primero; si hay red, reconcilia y devuelve el estado fresco. */
    suspend fun loadRoutes(groupId: String): List<ClubRouteEntity> {
        val cached = routeDao.getRoutes(groupId)
        val res = api.getClubRoutes(groupId).getOrNull()
        if (res == null || !res.isSuccess || res.body == null) return cached

        val arr = res.body["routes"] as? JsonArray ?: return cached
        val fresh = arr.mapNotNull { element ->
            val o = element as? JsonObject ?: return@mapNotNull null
            val id = o["id"]?.asText() ?: return@mapNotNull null
            ClubRouteEntity(
                id = id,
                groupId = o["group_id"]?.asText() ?: groupId,
                createdBy = o["created_by"]?.asText().orEmpty(),
                title = o["title"]?.asText() ?: "Ruta",
                description = o["description"].asNullableText(),
                routeRef = o["route_ref"].asNullableText(),
                waypointsJson = o["waypoints_json"]?.takeIf { it !is JsonNull }?.toString(),
                startsAt = o["starts_at"].asNullableText(),
                endsAt = o["ends_at"].asNullableText(),
                status = o["status"].asNullableText() ?: "published",
                createdAt = o["created_at"].asNullableText(),
                updatedAt = o["updated_at"].asNullableText(),
                isPublic = o["is_public"].asNullableText()?.toBoolean() ?: false,
                publicSlug = o["public_slug"].asNullableText(),
                outboundStartedAt = o["outbound_started_at"].asNullableText(),
                destinationReachedAt = o["destination_reached_at"].asNullableText(),
                returnStartedAt = o["return_started_at"].asNullableText(),
                completedAt = o["completed_at"].asNullableText()
            )
        }
        // El backend es la fuente de verdad: reemplazar la caché del club atómicamente
        // dentro de una transacción Room evita estados intermedios vacíos ante lecturas concurrentes.
        val db = database ?: context?.let { runCatching { AppDatabase.getInstance(it) }.getOrNull() }
        if (db != null) {
            db.withTransaction {
                routeDao.replaceGroupRoutes(groupId, fresh)
            }
        } else {
            routeDao.replaceGroupRoutes(groupId, fresh)
        }
        return routeDao.getRoutes(groupId)
    }

    /**
     * Rodada vigente del club: delega en [com.rutabikersync.app.feature.groups.ClubRsvpUi.nextRoute]
     * (prioriza rodada activa/en retorno no completada sobre próxima futura).
     */
    suspend fun getNextRoute(groupId: String): ClubRouteEntity? =
        com.rutabikersync.app.feature.groups.ClubRsvpUi.nextRoute(routeDao.getRoutes(groupId))

    /** Devuelve una ruta individual desde la caché local por su id, si existe. */
    suspend fun cachedRouteById(routeId: String): ClubRouteEntity? =
        routeDao.getRouteById(routeId)

    private fun parseRouteInstant(value: String?): Instant? {
        if (value.isNullOrBlank()) return null
        return try {
            Instant.parse(value)
        } catch (_: DateTimeParseException) {
            try {
                OffsetDateTime.parse(value).toInstant()
            } catch (_: Exception) {
                null
            }
        }
    }

    /**
     * El propio endpoint ya limita la respuesta según `scope`: el miembro recibe
     * solo su fila y el presidente todas. Aquí no se refiltra: se respeta el
     * contrato del backend para no duplicar reglas de autorización en el cliente.
     */
    suspend fun loadRsvps(routeId: String): RsvpView {
        val cached = RsvpView(routeDao.getRsvps(routeId), routeDao.getSummary(routeId))
        val res = api.getRsvps(routeId).getOrNull()
        if (res == null || !res.isSuccess || res.body == null) return cached

        val arr = res.body["rsvps"] as? JsonArray ?: return cached
        val rows = arr.mapNotNull { element ->
            val o = element as? JsonObject ?: return@mapNotNull null
            val userId = o["user_id"]?.asText() ?: return@mapNotNull null
            RsvpEntity(
                routeId = routeId,
                userId = userId,
                status = o["status"]?.asText() ?: "pending",
                respondedAt = o["responded_at"]?.asText(),
                homeAt = o["home_at"]?.asText(),
                updatedAt = o["updated_at"]?.asText()
            )
        }

        val sObj = res.body["summary"] as? JsonObject
        val summary = RsvpSummaryEntity(
            routeId = routeId,
            scope = res.body["scope"]?.asText() ?: "member",
            confirmed = sObj?.get("confirmed").asInt(),
            enRoute = sObj?.get("en_route").asInt(),
            home = sObj?.get("home").asInt(),
            noGo = sObj?.get("no_go").asInt(),
            total = sObj?.get("total").asInt()
        )

        routeDao.deleteRsvpsForRoute(routeId)
        if (rows.isNotEmpty()) routeDao.insertRsvps(rows)
        routeDao.upsertSummary(summary)
        return RsvpView(routeDao.getRsvps(routeId), summary)
    }

    /** Roster real completo: directiva + miembros aceptados, con presencia y fase. */
    suspend fun loadRideRoster(routeId: String): RideRoster? {
        val res = api.getRideRoster(routeId).getOrNull() ?: return null
        if (!res.isSuccess || res.body == null) return null
        val route = res.body["route"] as? JsonObject ?: return null
        val rosterRows = mutableListOf<RideRosterCacheEntity>()
        val participants = (res.body["participants"] as? JsonArray)?.mapNotNull { element ->
            val o = element as? JsonObject ?: return@mapNotNull null
            val userId = o["userId"].asNullableText() ?: return@mapNotNull null
            val rawDisplayName = o["displayName"].asNullableText()
            val clubRole = o["clubRole"].asNullableText()
            val isLeader = o["isLeader"].asNullableText() == "true"
            val status = o["status"].asNullableText() ?: "pending"
            val onSiteAt = o["onSiteAt"].asNullableText()
            val homeAt = o["homeAt"].asNullableText()
            val respondedAt = o["respondedAt"].asNullableText()
            // Persistimos solo lo real: el "Piloto" es un fallback de UI, no un dato.
            rosterRows += RideRosterCacheEntity(
                routeId = routeId,
                userId = userId,
                displayName = rawDisplayName,
                clubRole = clubRole,
                isLeader = isLeader,
                status = status,
                onSiteAt = onSiteAt,
                homeAt = homeAt,
                respondedAt = respondedAt
            )
            RideRosterParticipant(
                userId = userId,
                displayName = rawDisplayName ?: "Piloto",
                clubRole = clubRole,
                isLeader = isLeader,
                status = status,
                onSiteAt = onSiteAt,
                homeAt = homeAt,
                respondedAt = respondedAt
            )
        } ?: emptyList()

        routeDao.deleteRosterForRoute(routeId)
        if (rosterRows.isNotEmpty()) routeDao.upsertRosterParticipants(rosterRows)
        routeDao.upsertRouteState(
            RideRouteStateEntity(
                routeId = routeId,
                startsAt = route["starts_at"].asNullableText(),
                outboundStartedAt = route["outbound_started_at"].asNullableText(),
                destinationReachedAt = route["destination_reached_at"].asNullableText(),
                returnStartedAt = route["return_started_at"].asNullableText(),
                completedAt = route["completed_at"].asNullableText()
            )
        )

        // Misma caché usada por el outbox: estados recientes disponibles sin red.
        routeDao.insertRsvps(
            participants.map { participant ->
                RsvpEntity(
                    routeId = routeId,
                    userId = participant.userId,
                    status = participant.status,
                    respondedAt = participant.respondedAt,
                    homeAt = participant.homeAt,
                    onSiteAt = participant.onSiteAt
                )
            }
        )
        return RideRoster(
            routeId = routeId,
            startsAt = route["starts_at"].asNullableText(),
            outboundStartedAt = route["outbound_started_at"].asNullableText(),
            destinationReachedAt = route["destination_reached_at"].asNullableText(),
            returnStartedAt = route["return_started_at"].asNullableText(),
            completedAt = route["completed_at"].asNullableText(),
            participants = participants
        )
    }

    /** Rutas ya persistidas: se pintan sin esperar red. */
    suspend fun cachedRoutes(groupId: String): List<ClubRouteEntity> = routeDao.getRoutes(groupId)

    /** RSVP y resumen ya persistidos: se pintan sin esperar red. */
    suspend fun cachedRsvps(routeId: String): RsvpView =
        RsvpView(routeDao.getRsvps(routeId), routeDao.getSummary(routeId))

    /** Lectura por lote de RSVP y resúmenes en caché para evitar tormenta N+1 en Room. */
    suspend fun cachedRsvpsBatch(routeIds: List<String>): Map<String, RsvpView> {
        if (routeIds.isEmpty()) return emptyMap()
        val rsvpsByRoute = routeDao.getRsvpsForRoutes(routeIds).groupBy { it.routeId }
        val summariesByRoute = routeDao.getSummariesForRoutes(routeIds).associateBy { it.routeId }
        return routeIds.associateWith { id ->
            RsvpView(rsvpsByRoute[id].orEmpty(), summariesByRoute[id])
        }
    }

    /**
     * Roster ya persistido. Devuelve null si nunca se sincronizó esa ruta:
     * nunca se inventan participantes ni fases.
     */
    suspend fun cachedRideRoster(routeId: String): RideRoster? {
        val state = routeDao.getRouteState(routeId) ?: return null
        val participants = routeDao.getRosterParticipants(routeId).map { row ->
            RideRosterParticipant(
                userId = row.userId,
                displayName = row.displayName ?: "Piloto",
                clubRole = row.clubRole,
                isLeader = row.isLeader,
                status = row.status,
                onSiteAt = row.onSiteAt,
                homeAt = row.homeAt,
                respondedAt = row.respondedAt
            )
        }
        return RideRoster(
            routeId = routeId,
            startsAt = state.startsAt,
            outboundStartedAt = state.outboundStartedAt,
            destinationReachedAt = state.destinationReachedAt,
            returnStartedAt = state.returnStartedAt,
            completedAt = state.completedAt,
            participants = participants
        )
    }

    /** Marca llegada offline; el worker enviará confirmed antes de /arrive. */
    suspend fun requestOnSite(routeId: String, userId: String) {
        val onSiteAt = Instant.now().toString()
        outboxDao.enqueue(
            RsvpOutboxEntity(
                routeId = routeId,
                userId = userId,
                targetStatus = "confirmed",
                operation = RsvpOutboxEntity.OPERATION_ARRIVE
            )
        )
        routeDao.insertRsvps(
            listOf(
                RsvpEntity(
                    routeId = routeId,
                    userId = userId,
                    status = "confirmed",
                    onSiteAt = onSiteAt
                )
            )
        )
        refreshPendingCount()
        context?.let { RsvpOutboxWorker.schedule(it) }
    }

    /** Inicio global online: solo se abre la cabina si el backend responde 2xx. */
    suspend fun startRoute(routeId: String): Result<ClubApiClient.ApiResponse> =
        api.startClubRoute(routeId)

    /** Notifica que el convoy alcanzó el destino programado. */
    suspend fun arriveDestination(routeId: String): Result<ClubApiClient.ApiResponse> =
        api.arriveDestination(routeId)

    /** Inicia formalmente la fase de retorno de la rodada. */
    suspend fun startReturnRoute(routeId: String): Result<ClubApiClient.ApiResponse> =
        api.startReturnRoute(routeId)

    /**
     * Escribe la intención en el outbox y refleja el estado en caché al instante.
     * Nunca lanza la petición en primer plano: la hace [RsvpOutboxWorker] al volver la red.
     */
    suspend fun requestRsvp(routeId: String, userId: String, targetStatus: String) {
        outboxDao.enqueue(
            RsvpOutboxEntity(
                routeId = routeId,
                userId = userId,
                targetStatus = targetStatus
            )
        )
        routeDao.insertRsvps(
            listOf(RsvpEntity(routeId = routeId, userId = userId, status = targetStatus))
        )
        refreshPendingCount()
        context?.let { RsvpOutboxWorker.schedule(it) }
    }
}
