package com.rutabikersync.app

import android.Manifest
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.view.KeyEvent
import androidx.fragment.app.FragmentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonPrimitive
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.core.content.ContextCompat
import androidx.compose.ui.Modifier
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import com.rutabikersync.app.core.mesh.BleMeshService
import com.rutabikersync.app.feature.update.AppConfigResponse
import com.rutabikersync.app.feature.update.AppUpdateDialog
import com.rutabikersync.app.feature.update.AppUpdatePrefs
import com.rutabikersync.app.feature.update.AppUpdateResponse
import com.rutabikersync.app.feature.update.MaintenanceBanner
import com.rutabikersync.app.feature.update.UpdateManager
import com.rutabikersync.app.feature.update.UpdatePromptPolicy
import com.rutabikersync.app.feature.auth.AuthState
import com.rutabikersync.app.feature.auth.AuthViewModel
import com.rutabikersync.app.feature.auth.ProfileSetupScreen
import com.rutabikersync.app.feature.auth.RoleSelectionScreen
import com.rutabikersync.app.feature.auth.WelcomeAuthScreen
import com.rutabikersync.app.ui.navigation.MainAppScaffold
import com.rutabikersync.app.ui.theme.RutaBikerSyncTheme

class MainActivity : FragmentActivity() {

    companion object {
        private const val TAG = "MainActivity"
        private const val PERMISSION_REQUEST_CODE = 2026
    }

    private var isVolumePttActive = false
    private val qaDebugLoginTrigger = kotlinx.coroutines.flow.MutableStateFlow(0)

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(android.graphics.Color.parseColor("#080D12")),
            navigationBarStyle = SystemBarStyle.dark(android.graphics.Color.parseColor("#111317"))
        )
        super.onCreate(savedInstanceState)
        val prefs = getSharedPreferences("rbs_theme_prefs", android.content.Context.MODE_PRIVATE)
        val startRidePreview = intent.getBooleanExtra("START_RIDE_PREVIEW", false)
        val startTacticalChat = intent.getBooleanExtra("START_TACTICAL_CHAT", false)
        val startMeshMonitor = intent.getBooleanExtra("START_MESH_MONITOR", false)
        val startRideHistory = intent.getBooleanExtra("START_RIDE_HISTORY", false)
        val loadDemoHistory = BuildConfig.DEBUG && intent.getBooleanExtra("LOAD_DEMO_HISTORY", false)
        val startGamificationProfile = intent.getBooleanExtra("START_GAMIFICATION_PROFILE", false)
        val startProfileTab = intent.getBooleanExtra("START_PROFILE_TAB", false)
        val startClubTab = intent.getBooleanExtra("START_CLUB_TAB", false)
        val startValenciaRoute = intent.getBooleanExtra("START_VALENCIA_ROUTE", false)
        val focusKeyboard = intent.getBooleanExtra("FOCUS_KEYBOARD", false)

        if (loadDemoHistory) {
            com.rutabikersync.app.feature.routes.RideScheduleRepository.loadDemoHistory()
        }

        requestMeshPermissions()
        handleDeepLink(intent)
        com.rutabikersync.app.core.network.ClubApiClient.getInstance().initContext(applicationContext)
        com.rutabikersync.app.feature.groups.ClubRepository.getInstance().syncWithLocalProfile(applicationContext)
        // Perfil del club y rodadas: pintar desde caché antes de esperar a la red.
        lifecycleScope.launch(Dispatchers.IO) {
            com.rutabikersync.app.feature.groups.ClubRepository.getInstance().restoreCachedClubs()
        }
        com.rutabikersync.app.core.network.RutaBikerMessagingService.syncFcmToken(applicationContext)

        // Configuración segura de barras del sistema (Dark Elite: post-decorView para evitar NPE en HyperOS / Android 14)
        window.decorView.post {
            window.statusBarColor = android.graphics.Color.parseColor("#080D12")
            window.navigationBarColor = android.graphics.Color.parseColor("#111317")
            androidx.core.view.WindowCompat.getInsetsController(window, window.decorView)?.apply {
                isAppearanceLightStatusBars = false
                isAppearanceLightNavigationBars = false
            }
        }

        setContent {
            val authViewModel: AuthViewModel = viewModel(factory = AuthViewModel.provideFactory(application))
            val authState by authViewModel.authState.collectAsState()
            val qaLoginSeq by qaDebugLoginTrigger.collectAsState()

            var isDarkMode by remember {
                mutableStateOf(prefs.getBoolean("dark_mode", true))
            }
            var showSplash by remember {
                mutableStateOf(!startRidePreview && !startTacticalChat && !startMeshMonitor && !startRideHistory && !startValenciaRoute && qaLoginSeq == 0)
            }
            if (BuildConfig.DEBUG) {
                LaunchedEffect(qaLoginSeq) {
                    if (qaLoginSeq > 0) {
                        authViewModel.checkSession()
                        showSplash = false
                    }
                }
            }
            var mustForceUpdate by remember { mutableStateOf(false) }
            var forcedUpdateUrl by remember {
                mutableStateOf("https://play.google.com/store/apps/details?id=com.rutabikersync.app")
            }
            var forcedUpdateNotes by remember {
                mutableStateOf("Existe una actualización obligatoria para continuar rodando con seguridad.")
            }

            val updatePrefs = remember { AppUpdatePrefs(this@MainActivity) }
            val updateManager = remember { UpdateManager(this@MainActivity) }
            val apiClient = com.rutabikersync.app.core.network.ClubApiClient.getInstance()
            var maintenanceConfig by remember {
                mutableStateOf<AppConfigResponse?>(updatePrefs.visibleCachedConfig())
            }
            var appUpdate by remember { mutableStateOf<AppUpdateResponse?>(null) }
            var installingUpdate by remember { mutableStateOf(false) }

            suspend fun refreshMaintenanceBanner() {
                val config = apiClient.fetchAppConfig().getOrNull() ?: return
                updatePrefs.saveCachedConfig(config)
                maintenanceConfig = config.takeIf {
                    it.values.maintenanceBanner.enabled && !updatePrefs.isBannerDismissed(it.configVersion)
                }
            }

            suspend fun refreshAppUpdate() {
                val update = apiClient.fetchAppUpdate().getOrNull() ?: return
                appUpdate = update.takeIf {
                    UpdatePromptPolicy.shouldPrompt(
                        BuildConfig.VERSION_CODE,
                        it,
                        updatePrefs.rejectedVersionCode()
                    )
                }
            }

            // Configuración y actualización se consultan en el arranque sin bloquear el splash.
            LaunchedEffect(Unit) {
                updatePrefs.consumeConfigRefreshPending()
                updatePrefs.consumeUpdateCheckPending()
                refreshMaintenanceBanner()
                refreshAppUpdate()
            }

            // FCM en primer plano escribe flags en SharedPreferences: reaccionamos sin canales nuevos.
            DisposableEffect(Unit) {
                val listener = SharedPreferences.OnSharedPreferenceChangeListener { prefs, key ->
                    when (key) {
                        AppUpdatePrefs.KEY_CONFIG_PENDING -> if (prefs.getBoolean(key, false)) {
                            updatePrefs.consumeConfigRefreshPending()
                            lifecycleScope.launch { refreshMaintenanceBanner() }
                        }
                        AppUpdatePrefs.KEY_UPDATE_PENDING -> if (prefs.getBoolean(key, false)) {
                            updatePrefs.consumeUpdateCheckPending()
                            lifecycleScope.launch { refreshAppUpdate() }
                        }
                    }
                }
                updatePrefs.registerListener(listener)
                onDispose { updatePrefs.unregisterListener(listener) }
            }

            // Comprobación de versión en paralelo: el splash ya no espera a la red.
            // Si el backend exige actualización, el diálogo bloqueante se muestra
            // encima de la app tan pronto como llegue la respuesta.
            LaunchedEffect(Unit) {
                val versionRes = runCatching {
                    com.rutabikersync.app.core.network.ClubApiClient.getInstance().checkAppVersion()
                }.getOrNull()
                if (versionRes?.isSuccess != true) return@LaunchedEffect
                val body = versionRes.getOrNull()?.body ?: return@LaunchedEffect
                val minVersionCode = runCatching {
                    body["minVersionCode"]?.jsonPrimitive?.intOrNull
                }.getOrNull() ?: 1
                val forceUpdate = runCatching {
                    body["forceUpdate"]?.jsonPrimitive?.booleanOrNull
                }.getOrNull() ?: false
                body["updateUrl"]?.jsonPrimitive?.content?.takeIf { it.isNotBlank() }?.let {
                    forcedUpdateUrl = it
                }
                body["releaseNotes"]?.jsonPrimitive?.content?.takeIf { it.isNotBlank() }?.let {
                    forcedUpdateNotes = it
                }
                if (forceUpdate && BuildConfig.VERSION_CODE < minVersionCode) {
                    mustForceUpdate = true
                }
            }

            RutaBikerSyncTheme(darkTheme = isDarkMode) {
                Box(modifier = Modifier.fillMaxSize()) {
                    if (showSplash) {
                        com.rutabikersync.app.feature.splash.SplashScreen(
                            onNavigateToApp = { showSplash = false }
                        )
                    } else {
                        when (val state = authState) {
                            is AuthState.NotAuthenticated -> {
                                val authError by authViewModel.authError.collectAsState()
                                val isAuthenticating by authViewModel.isAuthenticating.collectAsState()
                                val debugLoginCallback: ((String, String) -> Unit)? = if (BuildConfig.DEBUG) {
                                    { email, displayName ->
                                        authViewModel.onDebugEmailLogin(
                                            uid = "google-${email.lowercase()}",
                                            email = email.lowercase(),
                                            displayName = displayName,
                                            photoUrl = null
                                        )
                                    }
                                } else {
                                    null
                                }
                                WelcomeAuthScreen(
                                    activity = this@MainActivity,
                                    isDarkMode = isDarkMode,
                                    onToggleDarkMode = {
                                        val newMode = !isDarkMode
                                        isDarkMode = newMode
                                        prefs.edit().putBoolean("dark_mode", newMode).apply()
                                    },
                                    authErrorFromServer = authError,
                                    isAuthenticating = isAuthenticating,
                                    onDismissServerError = { authViewModel.clearAuthError() },
                                    onGoogleAuthSuccess = { idToken, email, displayName, photoUrl ->
                                        authViewModel.onGoogleLoginSuccess(
                                            idToken = idToken,
                                            uid = "google-${email.lowercase()}",
                                            email = email.lowercase(),
                                            displayName = displayName,
                                            photoUrl = photoUrl
                                        )
                                    },
                                    onDebugEmailLogin = debugLoginCallback
                                )
                            }
                            is AuthState.ProfileIncomplete -> {
                                ProfileSetupScreen(
                                    email = state.email,
                                    initialDisplayName = state.displayName,
                                    onSaveProfile = { alias, moto, pin, ecName, ecPhone, blood ->
                                        authViewModel.saveProfile(
                                            aliasBiker = alias,
                                            motorcycleModel = moto,
                                            pinColorHex = pin,
                                            emergencyContactName = ecName,
                                            emergencyContactPhone = ecPhone,
                                            bloodType = blood
                                        )
                                    },
                                    onCancelToOtherAccount = {
                                        authViewModel.logout()
                                    }
                                )
                            }
                            is AuthState.RoleNotChosen -> {
                                RoleSelectionScreen(
                                    userName = state.profile.aliasBiker,
                                    onRoleConfirmed = { role ->
                                        authViewModel.chooseRole(role)
                                    },
                                    userEmail = state.profile.email
                                )
                            }
                            is AuthState.Ready -> {
                                androidx.compose.runtime.LaunchedEffect(state.profile.uid) {
                                    val clubRepository = com.rutabikersync.app.feature.groups.ClubRepository
                                        .getInstance()
                                    clubRepository.syncWithLocalProfile(applicationContext)
                                    val authApiClient = com.rutabikersync.app.core.network.ClubApiClient
                                        .getInstance()
                                    authApiClient.onSessionExpired = {
                                        // onSessionExpired puede invocarse desde Dispatchers.IO;
                                        // authViewModel.logout() solo limpia estado en memoria y SharedPreferences.
                                        runOnUiThread {
                                            authViewModel.logout()
                                        }
                                    }
                                    val hasAccessToken = !authApiClient.accessToken.isNullOrBlank()
                                    val reauthOk = if (hasAccessToken) true else authApiClient.attemptSilentReauth()
                                    val hasRefreshToken = !authApiClient.refreshToken.isNullOrBlank()
                                    when (
                                        com.rutabikersync.app.feature.auth.resolveStartupSessionAction(
                                            hasAccessToken = hasAccessToken,
                                            silentReauthSucceeded = reauthOk,
                                            hasRefreshTokenAfterAttempt = hasRefreshToken
                                        )
                                    ) {
                                        com.rutabikersync.app.feature.auth.StartupSessionAction.PROCEED_ONLINE -> {
                                            clubRepository.syncWithRealBackend()
                                            authApiClient.ensureAuthenticatedUser()
                                            // Restaura perfil y fotos desde PostgreSQL cuando el
                                            // almacenamiento local quedó vacío (p. ej. reinstalación).
                                            authViewModel.hydrateProfileFromServer()
                                        }
                                        com.rutabikersync.app.feature.auth.StartupSessionAction.PROCEED_OFFLINE_KEEP_SESSION -> {
                                            android.widget.Toast.makeText(
                                                applicationContext,
                                                "Sin conexión con el servidor; trabajando en modo offline.",
                                                android.widget.Toast.LENGTH_SHORT
                                            ).show()
                                        }
                                        com.rutabikersync.app.feature.auth.StartupSessionAction.LOGOUT -> {
                                            authViewModel.logout()
                                            return@LaunchedEffect
                                        }
                                    }
                                }
                                MainAppScaffold(
                                    isDarkMode = isDarkMode,
                                    onToggleDarkMode = {
                                        val newMode = !isDarkMode
                                        isDarkMode = newMode
                                        prefs.edit().putBoolean("dark_mode", newMode).apply()
                                    },
                                    initialStartRidePreview = startRidePreview || startTacticalChat || startMeshMonitor,
                                    initialStartTacticalChat = startTacticalChat,
                                    initialStartMeshMonitor = startMeshMonitor,
                                    initialStartRideHistory = startRideHistory,
                                    initialFocusKeyboard = focusKeyboard,
                                    initialStartGamificationProfile = startGamificationProfile,
                                    initialSelectedTab = if (startProfileTab) 3 else if (startClubTab) 1 else 0,
                                    onLogout = {
                                        authViewModel.logout()
                                    }
                                )
                            }
                        }
                    }
                    maintenanceConfig?.let { config ->
                        MaintenanceBanner(
                            config = config,
                            onDismiss = {
                                updatePrefs.dismissBanner(config.configVersion)
                                maintenanceConfig = null
                            }
                        )
                    }
                }
                if (mustForceUpdate) {
                    com.rutabikersync.app.feature.splash.ForceUpdateDialog(
                        updateUrl = forcedUpdateUrl,
                        releaseNotes = forcedUpdateNotes
                    )
                }
                appUpdate?.let { update ->
                    AppUpdateDialog(
                        update = update,
                        installing = installingUpdate,
                        onInstall = {
                            // Evita dos descargas simultáneas por doble tap.
                            if (!installingUpdate) {
                                installingUpdate = true
                                lifecycleScope.launch {
                                    val installed = updateManager.downloadVerifyAndInstall(update)
                                    installingUpdate = false
                                    if (installed) {
                                        appUpdate = null
                                    } else {
                                        android.widget.Toast.makeText(
                                            this@MainActivity,
                                            "No se pudo verificar la actualización",
                                            android.widget.Toast.LENGTH_LONG
                                        ).show()
                                    }
                                }
                            }
                        },
                        onPostpone = {
                            updatePrefs.rememberRejectedVersion(update.versionCode)
                            appUpdate = null
                        }
                    )
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleDeepLink(intent)
        com.rutabikersync.app.core.network.RutaBikerMessagingService.syncFcmToken(applicationContext)
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        if (keyCode == KeyEvent.KEYCODE_VOLUME_DOWN || keyCode == KeyEvent.KEYCODE_HEADSETHOOK) {
            if (event?.repeatCount == 0 && !isVolumePttActive) {
                isVolumePttActive = true
                Log.i(TAG, "Hardware Key PTT presionado (keyCode=$keyCode) -> ACTION_PTT_START")
                sendPttAction(BleMeshService.ACTION_PTT_START)
                return true
            }
            if (isVolumePttActive) {
                return true
            }
        }
        return super.onKeyDown(keyCode, event)
    }

    override fun onKeyUp(keyCode: Int, event: KeyEvent?): Boolean {
        if (keyCode == KeyEvent.KEYCODE_VOLUME_DOWN || keyCode == KeyEvent.KEYCODE_HEADSETHOOK) {
            if (isVolumePttActive) {
                isVolumePttActive = false
                Log.i(TAG, "Hardware Key PTT liberado (keyCode=$keyCode) -> ACTION_PTT_STOP")
                sendPttAction(BleMeshService.ACTION_PTT_STOP)
                return true
            }
        }
        return super.onKeyUp(keyCode, event)
    }

    private fun handleDeepLink(intent: Intent?) {
        val uri = intent?.data ?: return
        if (uri.scheme == "rbs" && uri.host == "ptt") {
            when (uri.getQueryParameter("action")) {
                "start" -> {
                    Log.i(TAG, "Deep Link rbs://ptt?action=start procesado")
                    sendPttAction(BleMeshService.ACTION_PTT_START)
                }
                "stop" -> {
                    Log.i(TAG, "Deep Link rbs://ptt?action=stop procesado")
                    sendPttAction(BleMeshService.ACTION_PTT_STOP)
                }
            }
        } else if (uri.scheme == "rbs" && uri.host == "debug") {
            handleDebugDeepLink(uri)
        }
    }

    private fun handleDebugDeepLink(uri: android.net.Uri) {
        if (!BuildConfig.DEBUG) return
        when (uri.path) {
            "/emit-multihop" -> {
                val ttl = uri.getQueryParameter("ttl")?.toIntOrNull() ?: 5
                Log.i(TAG, "Deep Link rbs://debug/emit-multihop procesado (ttl=$ttl)")
                val intentService = Intent(this, BleMeshService::class.java).apply {
                    action = BleMeshService.ACTION_EMIT_MULTIHOP
                    putExtra(BleMeshService.EXTRA_TTL, ttl)
                }
                try {
                    ContextCompat.startForegroundService(this, intentService)
                } catch (_: Exception) {
                    startService(intentService)
                }
            }
            "/qa-login" -> {
                val request = com.rutabikersync.app.feature.auth.QaDebugLoginParser.parse(
                    aliasParam = uri.getQueryParameter("alias"),
                    emailParam = uri.getQueryParameter("email"),
                    roleParam = uri.getQueryParameter("role")
                )
                val repo = com.rutabikersync.app.feature.auth.ProfileRepository(applicationContext)
                com.rutabikersync.app.feature.auth.QaDebugLoginParser.applyToRepository(repo, request)
                applicationContext.getSharedPreferences("rbs_auth_prefs", MODE_PRIVATE)
                    .edit()
                    .putBoolean("is_adult_18_confirmed", true)
                    .apply()
                com.rutabikersync.app.feature.groups.ClubRepository.getInstance().syncWithLocalProfile(applicationContext)
                qaDebugLoginTrigger.value = qaDebugLoginTrigger.value + 1
                Log.i(TAG, "Deep Link rbs://debug/qa-login procesado (role=${request.role})")
            }
        }
    }

    private fun sendPttAction(action: String) {
        val intent = Intent(this, BleMeshService::class.java).apply {
            this.action = action
        }
        try {
            ContextCompat.startForegroundService(this, intent)
        } catch (e: Exception) {
            Log.w(TAG, "Error iniciando servicio PTT vía foreground, fallback a startService: ${e.message}")
            try {
                startService(intent)
            } catch (ex: Exception) {
                val message = "No se pudo iniciar el PTT: ${ex.message ?: "error desconocido"}"
                Log.e(TAG, message)
                runCatching {
                    android.widget.Toast.makeText(this, message, android.widget.Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    private fun requestMeshPermissions() {
        val permissions = mutableListOf(
            Manifest.permission.RECORD_AUDIO,
            Manifest.permission.ACCESS_FINE_LOCATION,
            Manifest.permission.ACCESS_COARSE_LOCATION
        )

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            permissions.add(Manifest.permission.BLUETOOTH_SCAN)
            permissions.add(Manifest.permission.BLUETOOTH_ADVERTISE)
            permissions.add(Manifest.permission.BLUETOOTH_CONNECT)
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            permissions.add(Manifest.permission.POST_NOTIFICATIONS)
        }

        val missing = permissions.filter {
            ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED
        }

        if (missing.isNotEmpty()) {
            Log.i(TAG, "Solicitando permisos de radio y audio pendientes: $missing")
            requestPermissions(missing.toTypedArray(), PERMISSION_REQUEST_CODE)
        }
    }
}
