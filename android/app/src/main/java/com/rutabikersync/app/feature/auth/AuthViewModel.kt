package com.rutabikersync.app.feature.auth

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.rutabikersync.app.core.network.ClubApiClient
import com.rutabikersync.app.core.network.RutaBikerMessagingService
import com.rutabikersync.app.feature.groups.AccountType
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import java.util.Locale

/**
 * ViewModel que gobierna la máquina de estados de autenticación y onboarding de Ruta Biker Sync.
 */
class AuthViewModel @JvmOverloads constructor(
    application: Application,
    private val repository: IProfileRepository = ProfileRepository(application.applicationContext),
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val onReadySideEffect: () -> Unit = {
        RutaBikerMessagingService.syncFcmToken(application)
    },
    private val apiClientProvider: () -> ClubApiClient = {
        ClubApiClient.getInstance()
    }
) : AndroidViewModel(application) {

    companion object {
        fun provideFactory(
            application: Application,
            repository: IProfileRepository = ProfileRepository(application.applicationContext)
        ): ViewModelProvider.Factory = object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>): T {
                if (modelClass.isAssignableFrom(AuthViewModel::class.java)) {
                    return AuthViewModel(application, repository) as T
                }
                throw IllegalArgumentException("Unknown ViewModel class: ${modelClass.name}")
            }
        }
    }

    private val _authState = MutableStateFlow<AuthState>(AuthState.NotAuthenticated)
    val authState: StateFlow<AuthState> = _authState.asStateFlow()

    private val _authError = MutableStateFlow<String?>(null)
    val authError: StateFlow<String?> = _authError.asStateFlow()

    private val _isAuthenticating = MutableStateFlow(false)
    val isAuthenticating: StateFlow<Boolean> = _isAuthenticating.asStateFlow()

    fun clearAuthError() {
        _authError.value = null
    }

    init {
        checkSession()
    }

    /**
     * Evalúa el estado de autenticación actual de forma determinista al arrancar la app.
     */
    fun checkSession() {
        if (!repository.isAuthenticated()) {
            _authState.value = AuthState.NotAuthenticated
            return
        }

        val uid = repository.getGoogleUid()
        val email = repository.getGoogleEmail()

        if (uid.isNullOrBlank() || email.isNullOrBlank()) {
            _authState.value = AuthState.NotAuthenticated
            return
        }

        val profile = repository.getUserProfile()
        if (profile == null || !repository.isProfileComplete()) {
            _authState.value = AuthState.ProfileIncomplete(
                uid = uid,
                email = email,
                displayName = profile?.aliasBiker?.ifBlank { null } ?: email.substringBefore("@"),
                photoUrl = repository.getGooglePhotoUrl()
            )
            return
        }

        val role = repository.getUserRole()
        if (role == null) {
            _authState.value = AuthState.RoleNotChosen(profile)
            return
        }

        val clubId = repository.getClubId()
        _authState.value = AuthState.Ready(
            profile = profile,
            role = role,
            clubId = clubId
        )
        onReadySideEffect()
    }

    /**
     * Intercambia el Google ID Token en el backend (POST /v1/auth/google) y solo transiciona
     * fuera de NotAuthenticated si el servidor emite accessToken + refreshToken válidos.
     */
    fun onGoogleLoginSuccess(
        idToken: String,
        uid: String,
        email: String,
        displayName: String?,
        photoUrl: String?,
        // Fallback al país del dispositivo (ISO-3166-1 alpha-2) y 'VE' si no está disponible;
        // el piloto puede ajustar su configuración regional posteriormente desde su perfil.
        countryCode: String = Locale.getDefault().country
            .uppercase(Locale.ROOT)
            .takeIf { it.length == 2 } ?: "VE"
    ) {
        viewModelScope.launch {
            _isAuthenticating.value = true
            _authError.value = null
            val res = withContext(ioDispatcher) {
                apiClientProvider().loginWithGoogle(
                    idToken = idToken,
                    countryCode = countryCode,
                    acceptedTermsAndConvivencia = true,
                    isAdultConfirmed = true,
                    policyVersion = "2026-01"
                )
            }
            _isAuthenticating.value = false
            val apiRes = res.getOrNull()
            if (apiRes == null || !apiRes.isSuccess) {
                val code = apiRes?.statusCode
                _authError.value = when (code) {
                    401 -> "No pudimos verificar tu cuenta de Google. Intenta de nuevo."
                    403 -> "Tu cuenta no se encuentra activa o no cumple el requisito de edad."
                    429 -> "Demasiados intentos de acceso. Espera unos minutos e intenta de nuevo."
                    503 -> "El inicio de sesión con Google no está disponible temporalmente."
                    else -> "Sin conexión con el servidor (HTTP ${code ?: "red"}). Reintenta."
                }
                _authState.value = AuthState.NotAuthenticated
                return@launch
            }
            val backendUid = (apiRes.body?.get("user") as? JsonObject)
                ?.get("id")?.let { elem ->
                    runCatching { elem.jsonPrimitive.contentOrNull }.getOrNull()
                }
                ?: runCatching { apiRes.body?.get("token")?.jsonPrimitive?.contentOrNull }.getOrNull()
                ?: uid
            transitionAfterAuthenticated(backendUid, email, displayName, photoUrl)
        }
    }

    /**
     * Acceso local solo para builds de depuración (BuildConfig.DEBUG).
     */
    fun onDebugEmailLogin(
        uid: String,
        email: String,
        displayName: String?,
        photoUrl: String? = null
    ) {
        viewModelScope.launch {
            transitionAfterAuthenticated(uid, email, displayName, photoUrl)
        }
    }

    private fun transitionAfterAuthenticated(
        uid: String,
        email: String,
        displayName: String?,
        photoUrl: String?
    ) {
        repository.setAuthenticated(uid, email, displayName, photoUrl)

        val existingProfile = repository.getUserProfile()
        if (existingProfile == null || !repository.isProfileComplete()) {
            _authState.value = AuthState.ProfileIncomplete(
                uid = uid,
                email = email,
                displayName = displayName ?: email.substringBefore("@"),
                photoUrl = photoUrl
            )
        } else {
            val role = repository.getUserRole()
            if (role == null) {
                _authState.value = AuthState.RoleNotChosen(existingProfile)
            } else {
                _authState.value = AuthState.Ready(
                    profile = existingProfile,
                    role = role,
                    clubId = repository.getClubId()
                )
            }
        }
    }

    /**
     * Guarda el perfil motero obligatorio.
     */
    fun saveProfile(
        aliasBiker: String,
        motorcycleModel: String,
        pinColorHex: String,
        emergencyContactName: String,
        emergencyContactPhone: String,
        bloodType: BloodType
    ): Boolean {
        val current = _authState.value
        val (uid, email, photoUrl) = when (current) {
            is AuthState.ProfileIncomplete -> Triple(current.uid, current.email, current.photoUrl)
            is AuthState.RoleNotChosen -> Triple(current.profile.uid, current.profile.email, current.profile.photoUrl)
            is AuthState.Ready -> Triple(current.profile.uid, current.profile.email, current.profile.photoUrl)
            is AuthState.NotAuthenticated -> {
                val u = repository.getGoogleUid() ?: return false
                val e = repository.getGoogleEmail() ?: return false
                Triple(u, e, repository.getGooglePhotoUrl())
            }
        }

        val updatedProfile = UserProfile(
            uid = uid,
            email = email,
            photoUrl = photoUrl,
            aliasBiker = aliasBiker.trim(),
            motorcycleModel = motorcycleModel.trim(),
            pinColorHex = pinColorHex,
            emergencyContactName = emergencyContactName.trim(),
            emergencyContactPhone = emergencyContactPhone.trim(),
            bloodType = bloodType
        )

        if (!updatedProfile.isComplete) {
            return false
        }

        repository.saveUserProfile(updatedProfile)

        // Deja copia en el backend desde el onboarding para poder hidratar perfil y
        // fotos en equipos nuevos. Sin conexión el guardado local sigue siendo válido.
        viewModelScope.launch(ioDispatcher) {
            runCatching {
                val api = apiClientProvider()
                api.initContext(getApplication())
                api.updateEnrichedProfile(updatedProfile)
            }
        }

        val role = repository.getUserRole()
        if (role == null) {
            _authState.value = AuthState.RoleNotChosen(updatedProfile)
        } else {
            _authState.value = AuthState.Ready(
                profile = updatedProfile,
                role = role,
                clubId = repository.getClubId()
            )
        }
        return true
    }

    /**
     * Define el propósito en la plataforma (Líder o Miembro).
     */
    fun chooseRole(role: AccountType) {
        val profile = repository.getUserProfile() ?: return
        repository.saveUserRole(role)
        val clubId = repository.getClubId()

        _authState.value = AuthState.Ready(
            profile = profile,
            role = role,
            clubId = clubId
        )
        onReadySideEffect()
    }

    /**
     * Asocia o actualiza el club al que pertenece el usuario.
     */
    fun updateClubId(clubId: String?) {
        repository.saveClubId(clubId)
        val current = _authState.value
        if (current is AuthState.Ready) {
            _authState.value = current.copy(clubId = clubId)
        }
    }

    /**
     * Hidrata el perfil local desde `GET /v1/users/me` sin pisar ediciones locales.
     * Se invoca al confirmar la sesión con el UID real del backend.
     */
    suspend fun hydrateProfileFromServer(): Boolean {
        val current = _authState.value as? AuthState.Ready ?: return false
        return runCatching {
            val api = apiClientProvider()
            api.initContext(getApplication())
            val response = api.getMyProfile().getOrNull() ?: return false
            if (!response.isSuccess) return false
            val remote = ProfileHydration.parse(response.body)?.let { snapshot ->
                // `GET /v1/users/me` puede devolver rutas relativas (`/v1/users/photo/...`).
                // El cargador de imágenes necesita una URL absoluta.
                fun absolute(url: String?): String? = when {
                    url.isNullOrBlank() -> url
                    url.startsWith("http://") || url.startsWith("https://") -> url
                    url.startsWith("/") -> api.baseUrl.trimEnd('/') + url
                    else -> url
                }
                snapshot.copy(
                    photoUrl = absolute(snapshot.photoUrl),
                    motorcyclePhotoUrl = absolute(snapshot.motorcyclePhotoUrl)
                )
            } ?: return false
            val merged = ProfileHydration.merge(current.profile, remote)
            if (merged != current.profile) {
                repository.saveUserProfile(merged)
                _authState.value = current.copy(profile = merged)
                true
            } else {
                false
            }
        }.getOrDefault(false)
    }

    /**
     * Cierra la sesión y regresa la máquina de estados al inicio. Conserva perfil,
     * contacto de emergencia y fotos en el dispositivo para la misma cuenta.
     */
    fun logout() {
        runCatching {
            val api = apiClientProvider()
            api.accessToken = null
            api.refreshToken = null
        }
        repository.clearSession()
        _authState.value = AuthState.NotAuthenticated
    }
}
