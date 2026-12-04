package com.rutabikersync.app.feature.auth

import android.app.Application
import androidx.lifecycle.viewModelScope
import com.rutabikersync.app.core.network.ClubApiClient
import com.rutabikersync.app.core.network.TokenCipherStore
import com.rutabikersync.app.feature.groups.AccountType
import com.rutabikersync.app.testing.MainDispatcherRule
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import java.util.UUID

/**
 * Falso en memoria del repositorio de perfil para pruebas deterministas y herméticas del AuthViewModel.
 */
class FakeProfileRepository : IProfileRepository {
    private var authenticated: Boolean = false
    private var uid: String? = null
    private var email: String? = null
    private var photoUrl: String? = null
    private var profile: UserProfile? = null
    private var role: AccountType? = null
    private var clubId: String? = null

    override fun isAuthenticated(): Boolean = authenticated
    override fun getGoogleUid(): String? = uid
    override fun getGoogleEmail(): String? = email
    override fun getGooglePhotoUrl(): String? = photoUrl

    override fun setAuthenticated(uid: String, email: String, displayName: String?, photoUrl: String?) {
        this.authenticated = true
        this.uid = uid
        this.email = email
        this.photoUrl = photoUrl
    }

    override fun getUserProfile(): UserProfile? = profile
    override fun isProfileComplete(): Boolean = profile?.isComplete == true

    override fun saveUserProfile(profile: UserProfile) {
        this.profile = profile
    }

    override fun getUserRole(): AccountType? = role
    override fun saveUserRole(role: AccountType) {
        this.role = role
    }

    override fun getClubId(): String? = clubId
    override fun saveClubId(clubId: String?) {
        this.clubId = clubId
    }

    override fun clearSession() {
        authenticated = false
        clubId = null
    }

    override fun clearAll() {
        authenticated = false
        uid = null
        email = null
        photoUrl = null
        profile = null
        role = null
        clubId = null
    }
}

/**
 * Pruebas unitarias de la máquina de estados AuthViewModel (Bloque A).
 * Verifica que ninguna pantalla principal pueda abrirse sin pasar por la cadena estricta de gates.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class AuthViewModelTest {

    @get:Rule
    val mainDispatcherRule = MainDispatcherRule()

    private class InMemoryTokenStore : TokenCipherStore {
        override val isUsingHardwareAndroidKeystore: Boolean = false
        override val requiresRelogin: Boolean = false
        private var token: String? = null
        override fun saveRefreshToken(refreshToken: String) { token = refreshToken }
        override fun loadRefreshToken(): String? = token
        override fun clear() { token = null }
    }

    private lateinit var fakeRepo: FakeProfileRepository
    private lateinit var app: Application
    private lateinit var fakeApiClient: ClubApiClient
    private val createdViewModels = mutableListOf<AuthViewModel>()

    @Before
    fun setUp() {
        fakeRepo = FakeProfileRepository()
        app = Application()
        fakeApiClient = ClubApiClient(
            baseUrl = "http://127.0.0.1:1",
            tokenStore = InMemoryTokenStore(),
            ioDispatcher = mainDispatcherRule.testDispatcher,
            requestExecutorOverride = { _, _, _ -> Result.success(ClubApiClient.ApiResponse(200, null)) }
        )
    }

    @After
    fun tearDown() {
        createdViewModels.forEach { it.viewModelScope.cancel() }
        createdViewModels.clear()
    }

    private fun createViewModel(): AuthViewModel = AuthViewModel(
        application = app,
        repository = fakeRepo,
        ioDispatcher = mainDispatcherRule.testDispatcher,
        onReadySideEffect = {},
        apiClientProvider = { fakeApiClient }
    ).also { createdViewModels.add(it) }

    @Test
    fun `checkSession emite NotAuthenticated si no hay sesion iniciada`() {
        val viewModel = createViewModel()
        assertEquals(AuthState.NotAuthenticated, viewModel.authState.value)
    }

    @Test
    fun `checkSession emite NotAuthenticated si UID o email son nulos aunque isAuth sea true`() {
        fakeRepo.setAuthenticated("", "", null, null)
        val viewModel = createViewModel()
        viewModel.checkSession()
        assertEquals(AuthState.NotAuthenticated, viewModel.authState.value)
    }

    @Test
    fun `checkSession emite ProfileIncomplete si hay sesion Google pero perfil no existe o es incompleto`() {
        val testUid = UUID.randomUUID().toString()
        val testEmail = "piloto@biker.com"
        fakeRepo.setAuthenticated(testUid, testEmail, "Piloto", null)

        val viewModel = createViewModel()
        viewModel.checkSession()

        val state = viewModel.authState.value
        assertTrue("Debe estar en ProfileIncomplete", state is AuthState.ProfileIncomplete)
        val incomplete = state as AuthState.ProfileIncomplete
        assertEquals(testUid, incomplete.uid)
        assertEquals(testEmail, incomplete.email)
    }

    @Test
    fun `checkSession emite RoleNotChosen si el perfil motero esta completo pero rol es nulo`() {
        val testUid = UUID.randomUUID().toString()
        val testEmail = "piloto@biker.com"
        fakeRepo.setAuthenticated(testUid, testEmail, "Halcon", null)

        val completeProfile = UserProfile(
            uid = testUid,
            email = testEmail,
            aliasBiker = "Halcon",
            motorcycleModel = "Yamaha Tenere 700",
            pinColorHex = "#E5B869",
            emergencyContactName = "Laura",
            emergencyContactPhone = "04121234567",
            bloodType = BloodType.O_POS
        )
        fakeRepo.saveUserProfile(completeProfile)

        val viewModel = createViewModel()
        viewModel.checkSession()

        val state = viewModel.authState.value
        assertTrue("Debe estar en RoleNotChosen", state is AuthState.RoleNotChosen)
        val roleNotChosen = state as AuthState.RoleNotChosen
        assertEquals("Halcon", roleNotChosen.profile.aliasBiker)
        assertTrue(roleNotChosen.profile.isComplete)
    }

    @Test
    fun `checkSession emite Ready solo cuando el perfil esta completo Y el rol fue elegido`() {
        val testUid = UUID.randomUUID().toString()
        val testEmail = "lider@biker.com"
        fakeRepo.setAuthenticated(testUid, testEmail, "Lobo", null)

        val completeProfile = UserProfile(
            uid = testUid,
            email = testEmail,
            aliasBiker = "Lobo",
            motorcycleModel = "BMW R1250GS",
            pinColorHex = "#16A34A",
            emergencyContactName = "Carlos",
            emergencyContactPhone = "04141234567",
            bloodType = BloodType.A_POS
        )
        fakeRepo.saveUserProfile(completeProfile)
        fakeRepo.saveUserRole(AccountType.LEADER)
        fakeRepo.saveClubId("club-alpha-01")

        val viewModel = createViewModel()
        viewModel.checkSession()

        val state = viewModel.authState.value
        assertTrue("Debe ser Ready", state is AuthState.Ready)
        val ready = state as AuthState.Ready
        assertEquals(AccountType.LEADER, ready.role)
        assertEquals("club-alpha-01", ready.clubId)
        assertEquals("Lobo", ready.profile.aliasBiker)
    }

    @Test
    fun `saveProfile rechaza campos invalidos y no avanza de estado`() {
        val testUid = UUID.randomUUID().toString()
        val testEmail = "piloto@biker.com"
        fakeRepo.setAuthenticated(testUid, testEmail, "Piloto", null)

        val viewModel = createViewModel()
        viewModel.checkSession()

        // Intento con alias de 1 letra (invalido segun UserProfile.isComplete)
        val success = viewModel.saveProfile(
            aliasBiker = "X",
            motorcycleModel = "BMW R1250GS",
            pinColorHex = "#E5B869",
            emergencyContactName = "Maria",
            emergencyContactPhone = "04121234567",
            bloodType = BloodType.O_POS
        )

        assertFalse(success)
        assertTrue(viewModel.authState.value is AuthState.ProfileIncomplete)
        assertNull(fakeRepo.getUserProfile())
    }

    @Test
    fun `chooseRole persiste rol y transiciona a Ready de inmediato`() {
        val testUid = UUID.randomUUID().toString()
        val testEmail = "piloto@biker.com"
        fakeRepo.setAuthenticated(testUid, testEmail, "Rayo", null)

        val completeProfile = UserProfile(
            uid = testUid,
            email = testEmail,
            aliasBiker = "Rayo",
            motorcycleModel = "Honda Africa Twin",
            pinColorHex = "#2563EB",
            emergencyContactName = "Ana",
            emergencyContactPhone = "04121234567",
            bloodType = BloodType.O_NEG
        )
        fakeRepo.saveUserProfile(completeProfile)

        val viewModel = createViewModel()
        viewModel.checkSession()
        assertTrue(viewModel.authState.value is AuthState.RoleNotChosen)

        viewModel.chooseRole(AccountType.MEMBER)

        assertEquals(AccountType.MEMBER, fakeRepo.getUserRole())
        val finalState = viewModel.authState.value
        assertTrue(finalState is AuthState.Ready)
        assertEquals(AccountType.MEMBER, (finalState as AuthState.Ready).role)
    }

    @Test
    fun `logout cierra la sesion pero conserva perfil y rol para la misma cuenta`() {
        val testUid = UUID.randomUUID().toString()
        val testEmail = "piloto@biker.com"
        fakeRepo.setAuthenticated(testUid, testEmail, "Rayo", null)
        fakeRepo.saveUserRole(AccountType.MEMBER)
        val completeProfile = UserProfile(
            uid = testUid,
            email = testEmail,
            aliasBiker = "Rayo",
            motorcycleModel = "Honda Africa Twin",
            pinColorHex = "#2563EB",
            emergencyContactName = "Ana",
            emergencyContactPhone = "04121234567",
            bloodType = BloodType.O_NEG
        )
        fakeRepo.saveUserProfile(completeProfile)

        val viewModel = createViewModel()
        viewModel.logout()

        assertEquals(AuthState.NotAuthenticated, viewModel.authState.value)
        assertFalse(fakeRepo.isAuthenticated())
        assertNull(fakeRepo.getClubId())
        assertEquals(AccountType.MEMBER, fakeRepo.getUserRole())
        assertEquals("Rayo", fakeRepo.getUserProfile()?.aliasBiker)
        assertEquals("Ana", fakeRepo.getUserProfile()?.emergencyContactName)
    }
}
