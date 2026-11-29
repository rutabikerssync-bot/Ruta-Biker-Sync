package com.rutabikersync.app.feature.routes

import com.rutabikersync.app.feature.groups.ClubRole
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.text.SimpleDateFormat
import java.time.Instant
import java.util.Date
import java.util.Locale

/**
 * Repositorio central de programación de rodadas, confirmación de asistencia y protocolo de llegada segura a casa.
 */
object RideScheduleRepository {

    private val timeFormat = SimpleDateFormat("hh:mm a", Locale.getDefault())

    private val _currentRide = MutableStateFlow<ScheduledRide?>(null)
    val currentRide: StateFlow<ScheduledRide?> = _currentRide.asStateFlow()

    private val _isReturnPhase = MutableStateFlow(false)
    val isReturnPhase: StateFlow<Boolean> = _isReturnPhase.asStateFlow()

    fun setReturnPhase(isReturn: Boolean) {
        _isReturnPhase.value = isReturn
    }

    fun publishScheduledRide(ride: ScheduledRide) {
        _currentRide.value = ride
    }

    /**
     * Actualiza la confirmación de asistencia de un integrante específico.
     */
    fun updateAttendance(userId: String, newStatus: AttendanceStatus) {
        val current = _currentRide.value ?: return
        val nowFormatted = timeFormat.format(Date())
        val updated = current.confirmations.map { member ->
            if (member.userId == userId) {
                member.copy(
                    attendanceStatus = newStatus,
                    confirmedAtFormatted = if (newStatus == AttendanceStatus.CONFIRMED) "Hoy · $nowFormatted" else null
                )
            } else {
                member
            }
        }
        _currentRide.value = current.copy(confirmations = updated)
    }

    /**
     * Check-in de seguridad: El participante confirma que ha llegado sano y salvo a su casa.
     */
    fun confirmSafeHomeArrival(userId: String) {
        val current = _currentRide.value ?: return
        val nowFormatted = timeFormat.format(Date())
        val updated = current.confirmations.map { member ->
            if (member.userId == userId) {
                member.copy(
                    safeHomeStatus = SafeHomeStatus.SAFE_AT_HOME,
                    safeHomeAtFormatted = nowFormatted
                )
            } else {
                member
            }
        }
        _currentRide.value = current.copy(confirmations = updated)
    }

    /**
     * Crea una nueva rodada programada a partir de los puntos seleccionados en el mapa.
     */
    fun scheduleNewRide(
        title: String,
        originName: String,
        originLat: Double,
        originLon: Double,
        destinationName: String,
        destinationLat: Double,
        destinationLon: Double,
        selectedRoute: RouteAlternative = DefaultRouteCatalog.tovarDirecta,
        availableRoutes: List<RouteAlternative> = listOf(DefaultRouteCatalog.tovarDirecta, DefaultRouteCatalog.tovarElJarillo, DefaultRouteCatalog.tovarElJunquito),
        returnStrategy: ReturnStrategy,
        dispersionPointName: String,
        dispersionLat: Double,
        dispersionLon: Double,
        meetingTime: String,
        departureTime: String,
        dateSchedule: String,
        distanceKm: Double,
        estimatedMinutes: Int,
        description: String? = null,
        startsAt: Instant? = null
    ) {
        val newRide = ScheduledRide(
            id = "ride-custom-${System.currentTimeMillis()}",
            title = title,
            origin = WaypointLocation(
                name = originName,
                latitude = originLat,
                longitude = originLon,
                timeLabel = meetingTime
            ),
            destination = WaypointLocation(
                name = destinationName,
                latitude = destinationLat,
                longitude = destinationLon,
                timeLabel = departureTime
            ),
            selectedRoute = selectedRoute,
            availableRoutes = availableRoutes,
            returnPlan = ReturnPlan(
                strategy = returnStrategy,
                dispersionPoint = WaypointLocation(
                    name = dispersionPointName,
                    latitude = dispersionLat,
                    longitude = dispersionLon
                )
            ),
            safeArrivalProtocol = SafeArrivalProtocol(enabled = true),
            dateSchedule = dateSchedule,
            meetingTime = meetingTime,
            departureTime = departureTime,
            distanceKm = distanceKm,
            estimatedMinutes = estimatedMinutes,
            confirmations = emptyList(),
            isPublished = true,
            description = description,
            startsAt = startsAt
        )
        _currentRide.value = newRide
    }

    /** Vincula la ruta local guardada con el UUID publicado en club_routes. */
    fun attachClubRoute(routeId: String) {
        val current = _currentRide.value ?: return
        if (routeId.isBlank()) return
        _currentRide.value = current.copy(clubRouteId = routeId)
    }

    /**
     * Hidrata la rodada local desde una ruta publicada en el club para que todos los
     * miembros (no solo el creador) vean el mismo trazado y usen el mismo `clubRouteId`.
     */
    fun syncFromClubRoute(route: com.rutabikersync.app.core.clubroutes.ClubRouteEntity) {
        val raw = route.waypointsJson?.trim().orEmpty()
        if (raw.isBlank()) return
        val points = runCatching {
            val arr = kotlinx.serialization.json.Json.parseToJsonElement(raw) as? kotlinx.serialization.json.JsonArray
                ?: return@runCatching emptyList<LatLngPoint>()
            arr.mapNotNull { el ->
                val obj = el as? kotlinx.serialization.json.JsonObject ?: return@mapNotNull null
                val lat = (obj["lat"] as? kotlinx.serialization.json.JsonPrimitive)?.content?.toDoubleOrNull()
                    ?: return@mapNotNull null
                val lon = (obj["lon"] as? kotlinx.serialization.json.JsonPrimitive)?.content?.toDoubleOrNull()
                    ?: return@mapNotNull null
                LatLngPoint(lat, lon)
            }
        }.getOrDefault(emptyList())
        if (points.size < 2) return

        val existing = _currentRide.value
        if (existing != null && existing.clubRouteId == route.id && existing.selectedRoute.waypoints.size >= 2) {
            return
        }
        val start = points.first()
        val end = points.last()
        val syncedRoute = RouteAlternative(
            id = route.id,
            name = route.title,
            subtitle = route.description ?: "Ruta publicada del club",
            distanceKm = existing?.distanceKm ?: 0.0,
            estimatedMinutes = existing?.estimatedMinutes ?: 0,
            roadCondition = "Ruta sincronizada del club",
            difficulty = "Club",
            isRecommended = true,
            waypoints = points
        )
        _currentRide.value = ScheduledRide(
            id = route.id,
            title = route.title,
            origin = WaypointLocation("Salida", start.latitude, start.longitude),
            destination = WaypointLocation("Destino", end.latitude, end.longitude),
            selectedRoute = syncedRoute,
            availableRoutes = listOf(syncedRoute),
            returnPlan = existing?.returnPlan ?: ReturnPlan(),
            safeArrivalProtocol = existing?.safeArrivalProtocol ?: SafeArrivalProtocol(),
            dateSchedule = route.startsAt ?: "Programada",
            meetingTime = existing?.meetingTime ?: "--:--",
            departureTime = existing?.departureTime ?: "--:--",
            distanceKm = syncedRoute.distanceKm,
            estimatedMinutes = syncedRoute.estimatedMinutes,
            confirmations = existing?.confirmations ?: emptyList(),
            isPublished = true,
            description = route.description,
            startsAt = runCatching { route.startsAt?.let(Instant::parse) }.getOrNull(),
            clubRouteId = route.id
        )
    }

    // Historial oficial de rodadas completadas (inicia en cero para registros reales)
    private val _rideHistory = MutableStateFlow<List<RideHistoryItem>>(emptyList())
    val rideHistory: StateFlow<List<RideHistoryItem>> = _rideHistory.asStateFlow()

    private const val HISTORY_PREFS_NAME = "rbs_ride_history_prefs"
    private const val KEY_RIDE_HISTORY_JSON = "ride_history_json_v1"
    private const val MAX_PERSISTED_HISTORY = 100

    @Volatile
    private var historyPrefs: android.content.SharedPreferences? = null

    /**
     * Inicializa la persistencia local de la Bitácora de Rodadas.
     * Idempotente; seguro de llamar en App.onCreate() y RideService.onCreate().
     */
    @Synchronized
    fun initialize(context: android.content.Context) {
        if (historyPrefs != null) return
        val prefs = context.applicationContext.getSharedPreferences(HISTORY_PREFS_NAME, android.content.Context.MODE_PRIVATE)
        historyPrefs = prefs
        val raw = prefs.getString(KEY_RIDE_HISTORY_JSON, null)
        if (!raw.isNullOrBlank() && _rideHistory.value.isEmpty()) {
            _rideHistory.value = deserializeHistory(raw)
        }
    }

    private fun persistHistory(items: List<RideHistoryItem>) {
        val prefs = historyPrefs ?: return
        runCatching {
            val arr = org.json.JSONArray()
            items.take(MAX_PERSISTED_HISTORY).forEach { item ->
                arr.put(
                    org.json.JSONObject().apply {
                        put("id", item.id)
                        put("title", item.title)
                        put("dateFormatted", item.dateFormatted)
                        put("originName", item.originName)
                        put("destinationName", item.destinationName)
                        put("distanceKm", item.distanceKm)
                        put("durationMinutes", item.durationMinutes)
                        put("avgSpeedKmh", item.avgSpeedKmh)
                        put("confirmedParticipantsCount", item.confirmedParticipantsCount)
                        put("safeHomeCount", item.safeHomeCount)
                        put("roadType", item.roadType)
                        put("badgeStatus", item.badgeStatus)
                        put("leadRider", item.leadRider)
                        put("notes", item.notes)
                        put("meshKm", item.meshKm)
                        put("xpEarned", item.xpEarned)
                        put("clubName", item.clubName)
                        put("roleInRide", item.roleInRide)
                        put("relaysCount", item.relaysCount)
                        put("sosAssistsCount", item.sosAssistsCount)
                        put("timestampEpochMs", item.timestampEpochMs)
                    }
                )
            }
            prefs.edit().putString(KEY_RIDE_HISTORY_JSON, arr.toString()).apply()
        }
    }

    private fun deserializeHistory(raw: String): List<RideHistoryItem> = runCatching {
        val arr = org.json.JSONArray(raw)
        buildList(arr.length()) {
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                add(
                    RideHistoryItem(
                        id = obj.optString("id", "ride_$i"),
                        title = obj.optString("title", "Rodada en Convoy"),
                        dateFormatted = obj.optString("dateFormatted", ""),
                        originName = obj.optString("originName", "Punto de salida"),
                        destinationName = obj.optString("destinationName", "Destino"),
                        distanceKm = obj.optDouble("distanceKm", 0.0),
                        durationMinutes = obj.optInt("durationMinutes", 0),
                        avgSpeedKmh = obj.optInt("avgSpeedKmh", 0),
                        confirmedParticipantsCount = obj.optInt("confirmedParticipantsCount", 1),
                        safeHomeCount = obj.optInt("safeHomeCount", 1),
                        roadType = obj.optString("roadType", "Carretera nacional / Convoy"),
                        badgeStatus = obj.optString("badgeStatus", "✅ Completada"),
                        leadRider = obj.optString("leadRider", "Capitán de Ruta"),
                        notes = obj.optString("notes", ""),
                        meshKm = obj.optDouble("meshKm", 0.0),
                        xpEarned = obj.optInt("xpEarned", 0),
                        clubName = obj.optString("clubName", "Ruta Biker Sync"),
                        roleInRide = obj.optString("roleInRide", "Piloto"),
                        relaysCount = obj.optInt("relaysCount", 0),
                        sosAssistsCount = obj.optInt("sosAssistsCount", 0),
                        timestampEpochMs = obj.optLong("timestampEpochMs", System.currentTimeMillis())
                    )
                )
            }
        }
    }.getOrDefault(emptyList())

    /**
     * Sustituye la ruta activa por una recalculada sobre vías reales, manteniendo
     * sincronizadas la distancia y la duración que se muestran en la cabina.
     * Si no hay rodada publicada no se hace nada (no se inventa una ruta).
     */
    fun updateSelectedRoute(route: RouteAlternative) {
        val current = _currentRide.value ?: return
        _currentRide.value = current.copy(
            selectedRoute = route,
            distanceKm = route.distanceKm,
            estimatedMinutes = route.estimatedMinutes
        )
    }

    /**
     * Adopta una ruta recibida por malla como ruta activa. La orientación de
     * retorno NO se aplica aquí: se resuelve en lectura con [RouteOrientation].
     */
    fun activateMeshRoute(event: RouteMeshReceivedEvent): Boolean {
        if (!event.isHashVerified) return false
        updateSelectedRoute(event.route)
        return true
    }

    /**
     * Limpia completamente el historial de rodadas.
     */
    fun clearHistory() {
        _rideHistory.value = emptyList()
        historyPrefs?.edit()?.remove(KEY_RIDE_HISTORY_JSON)?.apply()
    }

    /**
     * Cancela o finaliza la rodada activa programada.
     */
    fun clearCurrentRide() {
        _currentRide.value = null
    }

    /**
     * Registra una rodada completada al inicio de la lista de historial con métricas analíticas.
     */
    @Synchronized
    fun recordCompletedRide(
        item: RideHistoryItem
    ) {
        val currentList = _rideHistory.value.filterNot { it.id == item.id }.toMutableList()
        currentList.add(0, item)
        _rideHistory.value = currentList
        persistHistory(currentList)
    }

    /**
     * Consolida y registra una rodada completada a partir de los submódulos de telemetría y gamificación.
     */
    fun recordCompletedRideWithMetrics(
        title: String,
        originName: String,
        destinationName: String,
        distanceKm: Double,
        meshKm: Double,
        durationMinutes: Int,
        xpEarned: Int,
        badgesUnlocked: List<String> = emptyList(),
        clubName: String = "Águilas del Camino MC",
        roleInRide: String = "Punta",
        relaysCount: Int = 0,
        sosAssistsCount: Int = 0,
        confirmedParticipantsCount: Int = 1,
        rideId: String? = null
    ) {
        val item = RideHistoryItem(
            id = rideId ?: "ride_${System.currentTimeMillis()}",
            title = title,
            dateFormatted = java.text.SimpleDateFormat("dd/MM/yyyy HH:mm", java.util.Locale.getDefault()).format(java.util.Date()),
            originName = originName,
            destinationName = destinationName,
            distanceKm = distanceKm,
            meshKm = meshKm,
            durationMinutes = durationMinutes,
            avgSpeedKmh = if (durationMinutes > 0) ((distanceKm / durationMinutes) * 60).toInt() else 0,
            confirmedParticipantsCount = confirmedParticipantsCount,
            safeHomeCount = confirmedParticipantsCount,
            roadType = "Carretera nacional / Convoy",
            badgeStatus = "✅ Completada",
            leadRider = "Capitán de Ruta",
            notes = "Rodada concluida con telemetría de malla y retorno seguro.",
            xpEarned = xpEarned,
            badgesUnlocked = badgesUnlocked,
            clubName = clubName,
            roleInRide = roleInRide,
            relaysCount = relaysCount,
            sosAssistsCount = sosAssistsCount,
            timestampEpochMs = System.currentTimeMillis()
        )
        recordCompletedRide(item)
    }

    /**
     * Genera datos de bitácora de muestra para verificación visual e inspección analítica.
     */
    fun loadDemoHistory() {
        val now = System.currentTimeMillis()
        val dayMs = 86400000L
        _rideHistory.value = listOf(
            RideHistoryItem(
                id = "ride_hist_01",
                title = "Travesía Sierra Nevada · Ruta de la Cumbre",
                dateFormatted = "Ayer, 08:30 AM",
                originName = "Mérida (Plaza Bolívar)",
                destinationName = "Páramo La Culata",
                distanceKm = 48.5,
                meshKm = 46.2,
                durationMinutes = 115,
                avgSpeedKmh = 38,
                confirmedParticipantsCount = 6,
                safeHomeCount = 6,
                roadType = "Pavimento de montaña / Curvas",
                badgeStatus = "✅ Completada",
                leadRider = "Oscar (Capitán)",
                roleInRide = "Punta",
                clubName = "Águilas del Camino MC",
                xpEarned = 145,
                badgesUnlocked = listOf("convoy_seguro", "sin_cobertura"),
                relaysCount = 38,
                sosAssistsCount = 0,
                timestampEpochMs = now - dayMs
            ),
            RideHistoryItem(
                id = "ride_hist_02",
                title = "Circuito Valles del Tuy · Enlace Off-Grid",
                dateFormatted = "Hace 3 días, 06:45 AM",
                originName = "Caracas (Hoyo de la Puerta)",
                destinationName = "Charallave Sur",
                distanceKm = 64.0,
                meshKm = 58.7,
                durationMinutes = 95,
                avgSpeedKmh = 52,
                confirmedParticipantsCount = 8,
                safeHomeCount = 8,
                roadType = "Autopista / Vía Rápida",
                badgeStatus = "✅ Completada",
                leadRider = "Carlos (Sargento)",
                roleInRide = "Scout",
                clubName = "Centauros de Acero MC",
                xpEarned = 180,
                badgesUnlocked = listOf("viajero", "racha_3"),
                relaysCount = 52,
                sosAssistsCount = 1,
                timestampEpochMs = now - (3 * dayMs)
            ),
            RideHistoryItem(
                id = "ride_hist_03",
                title = "Ruta Nocturna El Jarillo · Neblina Táctica",
                dateFormatted = "Hace 1 semana, 07:15 PM",
                originName = "San Antonio de los Altos",
                destinationName = "El Jarillo",
                distanceKm = 36.2,
                meshKm = 35.0,
                durationMinutes = 80,
                avgSpeedKmh = 29,
                confirmedParticipantsCount = 4,
                safeHomeCount = 4,
                roadType = "Asfalto quebrado / Neblina",
                badgeStatus = "✅ Completada",
                leadRider = "Oscar (Capitán)",
                roleInRide = "Punta",
                clubName = "Águilas del Camino MC",
                xpEarned = 110,
                badgesUnlocked = listOf("piloto_protegido"),
                relaysCount = 29,
                sosAssistsCount = 0,
                timestampEpochMs = now - (7 * dayMs)
            )
        )
    }
}