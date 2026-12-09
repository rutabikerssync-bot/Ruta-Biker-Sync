import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.ksp)
    alias(libs.plugins.google.services)
}

android {
    namespace = "com.rutabikersync.app"
    // Google Play 2026: API 36 obligatoria desde 2026-08-31 (TAREA 1).
    compileSdk = 36

    val gitCommit: String = runCatching {
        providers.exec {
            commandLine("git", "rev-parse", "--short", "HEAD")
        }.standardOutput.asText.get().trim()
    }.getOrDefault("unknown")

    val gitDirty: Boolean = runCatching {
        providers.exec {
            commandLine("git", "status", "--porcelain")
        }.standardOutput.asText.get().trim().isNotEmpty()
    }.getOrDefault(false)

    val localProperties = Properties().apply {
        val localPropertiesFile = rootProject.file("local.properties")
        if (localPropertiesFile.exists()) {
            load(localPropertiesFile.inputStream())
        }
    }
    val mapboxToken = localProperties.getProperty("mapbox.token") ?: System.getenv("MAPBOX_TOKEN") ?: ""
    val googleWebClientId = localProperties.getProperty("google.web.client.id")
        ?: System.getenv("GOOGLE_WEB_CLIENT_ID")
        ?: ""

    defaultConfig {
        applicationId = "com.rutabikersync.app"
        minSdk = 26          // Android 8.0; BLE extendido requiere 26+ (se comprueba en ejecución)
        targetSdk = 36
        versionCode = 11
        versionName = "0.2.9"
        buildConfigField("String", "GIT_COMMIT", "\"$gitCommit\"")
        buildConfigField("boolean", "GIT_DIRTY", "$gitDirty")
        buildConfigField("boolean", "UX_TEST_MODE", "false")
        buildConfigField("String", "MAPBOX_ACCESS_TOKEN", "\"$mapboxToken\"")
        buildConfigField("String", "GOOGLE_WEB_CLIENT_ID", "\"$googleWebClientId\"")
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    flavorDimensions += "mode"
    productFlavors {
        create("standard") {
            dimension = "mode"
            buildConfigField("boolean", "FIELD_TEST_MODE", "false")
            buildConfigField("boolean", "UX_TEST_MODE", "false")
        }
        create("uxTest") {
            dimension = "mode"
            applicationIdSuffix = ".uxtest"
            buildConfigField("boolean", "FIELD_TEST_MODE", "false")
            buildConfigField("boolean", "UX_TEST_MODE", "true")
            signingConfig = signingConfigs.getByName("debug")
        }
        create("fieldTest") {
            dimension = "mode"
            applicationIdSuffix = ".fieldtest"
            buildConfigField("boolean", "FIELD_TEST_MODE", "true")
            buildConfigField("boolean", "UX_TEST_MODE", "false")
            buildConfigField("boolean", "ALLOW_DEFAULT_TEST_RIDE_KEY", "true")
        }
    }

    sourceSets {
        getByName("uxTest") {
            java.srcDirs("src/standard/java")
        }
    }

    applicationVariants.all {
        if (flavorName == "uxTest") {
            buildConfigField("boolean", "DEV_PANEL_ENABLED", "false")
            buildConfigField("boolean", "ALLOW_DEFAULT_TEST_RIDE_KEY", "true")
        }
    }


    // B5-4 (ANDAMIAJE_LISTO, no cerrado): firma de release parametrizada sin fallback a debug. TODO_EXTERNAL:KEYSTORE TODO_EXTERNAL:CI
    // Precedencia: (a) Propiedades Gradle: -Prbs.keystore.path, -Prbs.keystore.password, -Prbs.key.alias, -Prbs.key.password
    //              (b) Variables de entorno: RBS_KEYSTORE_PATH, RBS_KEYSTORE_PASSWORD, RBS_KEY_ALIAS, RBS_KEY_PASSWORD
    // (c) Si falta cualquiera de las cuatro, el build de release DEBE fallar (configuraci?n/tarea) con mensaje claro listando lo que falta.
    // Si el path existe como valor pero el archivo no, falla con mensaje claro. Prohibido fallback a debug signing. No versionar keystore/secretos.
    val releaseSigningInputs = listOf(
        "rbs.keystore.path" to "RBS_KEYSTORE_PATH",
        "rbs.keystore.password" to "RBS_KEYSTORE_PASSWORD",
        "rbs.key.alias" to "RBS_KEY_ALIAS",
        "rbs.key.password" to "RBS_KEY_PASSWORD",
    )
    fun resolveReleaseSigning(prop: String, env: String): String =
        (providers.gradleProperty(prop).orNull ?: System.getenv(env) ?: "").trim()
    val releaseKeystorePath = resolveReleaseSigning("rbs.keystore.path", "RBS_KEYSTORE_PATH")
    val releaseStorePassword = resolveReleaseSigning("rbs.keystore.password", "RBS_KEYSTORE_PASSWORD")
    val releaseKeyAlias = resolveReleaseSigning("rbs.key.alias", "RBS_KEY_ALIAS")
    val releaseKeyPassword = resolveReleaseSigning("rbs.key.password", "RBS_KEY_PASSWORD")
    val releaseSigningMissing = releaseSigningInputs.filter { (p, e) -> resolveReleaseSigning(p, e).isBlank() }
        .map { (p, e) -> "-P$p / $e" }
    val releaseSigningReady = releaseSigningMissing.isEmpty()
    val releaseSigningKeystoreMissingFile = releaseSigningReady && !file(releaseKeystorePath).exists()
    val releasePackagingPrefixes = listOf(
        "assemble", "bundle", "package", "sign", "install", "publish"
    )
    val isReleaseSigningTaskRequested = gradle.startParameter.taskNames.any { rawName ->
        val task = rawName.substringAfterLast(':')
        val lower = task.lowercase()
        (lower.contains("release") && releasePackagingPrefixes.any { lower.startsWith(it) }) ||
            task.equals("verifyReleaseSigningConfigured", ignoreCase = true) ||
            task.equals("verifyStandardReleaseSecurity", ignoreCase = true) ||
            task.equals("assembleStandard", ignoreCase = true) ||
            task.equals("bundleStandard", ignoreCase = true) ||
            task.equals("assemble", ignoreCase = true) ||
            task.equals("bundle", ignoreCase = true)
    }
    if (isReleaseSigningTaskRequested) {
        if (!releaseSigningReady) {
            error(
                "B5-4 FALLO DE FIRMA RELEASE (configuraci?n): faltan secretos/propiedades: ${releaseSigningMissing.joinToString(", ")}. " +
                "Proveer -Prbs.keystore.path/-Prbs.keystore.password/-Prbs.key.alias/-Prbs.key.password o " +
                "RBS_KEYSTORE_PATH/RBS_KEYSTORE_PASSWORD/RBS_KEY_ALIAS/RBS_KEY_PASSWORD. " +
                "TODO_EXTERNAL:KEYSTORE TODO_EXTERNAL:CI. Prohibido fallback a debug signing."
            )
        }
        if (releaseSigningKeystoreMissingFile) {
            error("B5-4 FALLO DE FIRMA RELEASE (configuraci?n): keystore no encontrado en '$releaseKeystorePath'. TODO_EXTERNAL:KEYSTORE")
        }
    }

    signingConfigs {
        create("release") {
            if (releaseSigningReady) {
                storeFile = file(releaseKeystorePath)
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    // T-02/B1-4: BASE_URL de release parametrizada y auditable.
    // Precedencia: (1) propiedad Gradle -Prbs.prod.url=<https://...>, (2) variable de entorno RBS_PROD_URL,
    // (3) fallback controlado "https://rbs-pending.invalid" (bloquea release a prop?sito; no publicable).
    // Si (1)/(2) est?n definidos deben empezar por https:// y no contener example.invalid/TODO_EXTERNAL/localhost/.invalid/pending.
    val releaseBaseUrlProp = (providers.gradleProperty("rbs.prod.url").orNull ?: "").trim()
    val releaseBaseUrlEnv = (System.getenv("RBS_PROD_URL") ?: "").trim()
    val releaseBaseUrl: String = when {
        releaseBaseUrlProp.isNotBlank() -> {
            val u = releaseBaseUrlProp
            require(u.startsWith("https://", ignoreCase = true)) { "B1-4 FAIL_INSEGURO: -Prbs.prod.url debe empezar por https:// (actual: $u)" }
            require(!Regex("example\\.invalid|TODO_EXTERNAL|localhost|\\.invalid|pending", RegexOption.IGNORE_CASE).containsMatchIn(u)) {
                "B1-4 FAIL_PLACEHOLDER: -Prbs.prod.url no puede contener marcadores placeholder (example.invalid/TODO_EXTERNAL/localhost/.invalid/pending). Actual: $u"
            }
            u
        }
        releaseBaseUrlEnv.isNotBlank() -> {
            val u = releaseBaseUrlEnv
            require(u.startsWith("https://", ignoreCase = true)) { "B1-4 FAIL_INSEGURO: RBS_PROD_URL debe empezar por https:// (actual: $u)" }
            require(!Regex("example\\.invalid|TODO_EXTERNAL|localhost|\\.invalid|pending", RegexOption.IGNORE_CASE).containsMatchIn(u)) {
                "B1-4 FAIL_PLACEHOLDER: RBS_PROD_URL no puede contener marcadores placeholder (example.invalid/TODO_EXTERNAL/localhost/.invalid/pending). Actual: $u"
            }
            u
        }
        else -> "https://rbs-pending.invalid" // LISTO_PARA_URL_REAL: fallback intencional, gate regla 5 debe fallar hasta proveer URL real
    }

    // BASE_URL debug parametrizable: por defecto 127.0.0.1:3000 (requiere `adb reverse tcp:3000 tcp:3000`).
    // En dispositivos sin reverse se puede pasar -Prbs.debug.url=http://<IP_HOST>:3000 o RBS_DEBUG_URL.
    val debugBaseUrlProp = (providers.gradleProperty("rbs.debug.url").orNull ?: "").trim()
    val debugBaseUrlEnv = (System.getenv("RBS_DEBUG_URL") ?: "").trim()
    val debugBaseUrl: String = when {
        debugBaseUrlProp.isNotBlank() -> debugBaseUrlProp
        debugBaseUrlEnv.isNotBlank() -> debugBaseUrlEnv
        else -> "http://127.0.0.1:3000"
    }
    require(
        debugBaseUrl.startsWith("http://", ignoreCase = true) ||
            debugBaseUrl.startsWith("https://", ignoreCase = true)
    ) { "BASE_URL debug inválida: $debugBaseUrl" }

    // UUID de una rodada real creada en el backend. No se versiona: se inyecta
    // mediante -Prbs.pilot.rideId o RBS_PILOT_RIDE_ID al compilar el APK piloto.
    val pilotRideId = (
        providers.gradleProperty("rbs.pilot.rideId").orNull ?: System.getenv("RBS_PILOT_RIDE_ID") ?: ""
    ).trim()
    val rideUuidPattern = Regex(
        "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
    )
    require(pilotRideId.isBlank() || rideUuidPattern.matches(pilotRideId)) {
        "RBS_PILOT_RIDE_ID debe ser un UUID válido o estar vacío"
    }

    // Render free no admite Persistent Disk: el APK de sideload se publica en el
    // repo y debe caber en el limite de 100 MB de GitHub. Comprimir las .so
    // (extractNativeLibs=true) ahorra ~40 MB conservando TODOS los ABIs,
    // incluidos x86/x86_64, sin cambios en backend ni en la app.
    packaging {
        jniLibs {
            useLegacyPackaging = true
        }
    }

    buildTypes {
        debug {
            buildConfigField("boolean", "DEV_PANEL_ENABLED", "true")
            buildConfigField("boolean", "ALLOW_DEFAULT_TEST_RIDE_KEY", "true")
            // T-02 (B1-4): localhost/HTTP solo en debug (overlay cleartext habilitado en src/debug).
            buildConfigField("String", "BASE_URL", "\"$debugBaseUrl\"")
            buildConfigField("String", "PILOT_RIDE_ID", "\"$pilotRideId\"")
        }
        release {
            signingConfig = signingConfigs.getByName("release")
            // T-02/B1-4: BASE_URL release (prop rbs.prod.url > env RBS_PROD_URL > fallback .invalid que bloquea release).
            buildConfigField("String", "BASE_URL", "\"$releaseBaseUrl\"")
            buildConfigField("String", "PILOT_RIDE_ID", "\"\"")
            isMinifyEnabled = true       // ofuscaci?n R8 (app de c?digo cerrado)
            isShrinkResources = true
            buildConfigField("boolean", "DEV_PANEL_ENABLED", "false")
            buildConfigField("boolean", "ALLOW_DEFAULT_TEST_RIDE_KEY", "false")
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    testOptions {
        unitTests.isReturnDefaultValues = true
        unitTests.all {
            it.maxParallelForks = (Runtime.getRuntime().availableProcessors() / 2).coerceAtLeast(2)
            it.forkEvery = 0
        }
    }
}

androidComponents {
    beforeVariants { variantBuilder ->
        // Deshabilitar uxTestRelease para que uxTest con ALLOW_DEFAULT_TEST_RIDE_KEY=true solo exista en Debug
        if (variantBuilder.productFlavors.any { it.second == "uxTest" } && variantBuilder.buildType == "release") {
            variantBuilder.enable = false
        }
    }
}


val verifyReleaseSigningConfigured = tasks.register("verifyReleaseSigningConfigured") {
    group = "verification"
    description = "Falla si standardRelease no tiene firma release v?lida (B5-4, sin fallback a debug). ANDAMIAJE_LISTO."
    doLast {
        fun resolve(prop: String, env: String): String =
            (providers.gradleProperty(prop).orNull ?: System.getenv(env) ?: "").trim()
        val inputs = listOf(
            Triple("rbs.keystore.path", "RBS_KEYSTORE_PATH", "path"),
            Triple("rbs.keystore.password", "RBS_KEYSTORE_PASSWORD", "storePassword"),
            Triple("rbs.key.alias", "RBS_KEY_ALIAS", "keyAlias"),
            Triple("rbs.key.password", "RBS_KEY_PASSWORD", "keyPassword"),
        )
        val values = inputs.associate { (p, e, _) -> "$p/$e" to resolve(p, e) }
        val missing = values.filterValues { it.isBlank() }.keys.toList()
        check(missing.isEmpty()) {
            "B5-4 FALLO DE FIRMA RELEASE: faltan secretos/propiedades: ${missing.joinToString(", ")}. " +
            "Proveer -Prbs.keystore.path, -Prbs.keystore.password, -Prbs.key.alias, -Prbs.key.password " +
            "o RBS_KEYSTORE_PATH, RBS_KEYSTORE_PASSWORD, RBS_KEY_ALIAS, RBS_KEY_PASSWORD. " +
            "TODO_EXTERNAL:KEYSTORE TODO_EXTERNAL:CI. Prohibido fallback a debug signing."
        }
        val ksPath = resolve("rbs.keystore.path", "RBS_KEYSTORE_PATH")
        check(file(ksPath).exists()) {
            "B5-4 FALLO DE FIRMA RELEASE: keystore no encontrado en '$ksPath'. " +
            "TODO_EXTERNAL:KEYSTORE. Prohibido fallback a debug signing."
        }
        logger.lifecycle("? B5-4: configuraci?n de firma release presente (4 variables provistas y keystore existente).")
    }
}



val verifyReleaseSecurityScript = tasks.register<Exec>("verifyReleaseSecurityScript") {
    group = "verification"
    description = "Ejecuta scripts/verify_release_security (.sh/.ps1) - condición 5 T-01..T-08"
    dependsOn("generateStandardReleaseBuildConfig")
    val repoRoot = rootProject.projectDir.parentFile
    workingDir = repoRoot
    if (System.getProperty("os.name").lowercase().contains("windows")) {
        commandLine("powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", repoRoot.resolve("scripts/verify_release_security.ps1").absolutePath)
    } else {
        commandLine("bash", repoRoot.resolve("scripts/verify_release_security.sh").absolutePath)
    }
}

val verifyStandardReleaseSecurity = tasks.register("verifyStandardReleaseSecurity") {
    group = "verification"
    description = "Garantiza que standardRelease tiene ALLOW_DEFAULT_TEST_RIDE_KEY=false y DEV_PANEL_ENABLED=false"
    dependsOn("generateStandardReleaseBuildConfig")
    dependsOn(verifyReleaseSigningConfigured)
    dependsOn(verifyReleaseSecurityScript)
    doLast {
        val buildConfigFile = file("build/generated/source/buildConfig/standard/release/com/rutabikersync/app/BuildConfig.java")
        check(buildConfigFile.exists()) { "BuildConfig.java para standardRelease no fue generado en ${buildConfigFile.absolutePath}" }
        val text = buildConfigFile.readText()
        check(text.contains("boolean ALLOW_DEFAULT_TEST_RIDE_KEY = false;")) {
            "FALLO DE SEGURIDAD: ALLOW_DEFAULT_TEST_RIDE_KEY debe ser false en standardRelease"
        }
        check(text.contains("boolean DEV_PANEL_ENABLED = false;")) {
            "FALLO DE SEGURIDAD: DEV_PANEL_ENABLED debe ser false en standardRelease"
        }
        logger.lifecycle("✓ Verificación de seguridad standardRelease superada: ALLOW_DEFAULT_TEST_RIDE_KEY=false y DEV_PANEL_ENABLED=false")
    }
}

// Enlazar como dependencia obligatoria para que nunca se ensamble ni se genere bundle release sin la verificación
tasks.matching { it.name in listOf("assembleStandardRelease", "bundleStandardRelease") }.configureEach {
    dependsOn(verifyStandardReleaseSecurity)
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.lifecycle.runtime)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.navigation.compose)

    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.ui.tooling.preview)
    implementation(libs.compose.material3)
    implementation(libs.compose.material.icons)
    debugImplementation(libs.compose.ui.tooling)

    implementation(libs.room.runtime)
    implementation(libs.room.ktx)
    ksp(libs.room.compiler)

    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.androidx.datastore)
    implementation(libs.androidx.work)

    implementation(libs.maplibre)
    implementation(libs.tink)
    implementation(libs.concentus)
    // 5.2: Autenticación biométrica (Fase 5 — VaultBiometricGate)
    implementation(libs.androidx.biometric)
    implementation(libs.androidx.fragment.ktx)
    // 6.0: Google Sign-In via Credential Manager
    implementation(libs.credentials)
    implementation(libs.credentials.play.services)
    implementation(libs.google.id)
    implementation(libs.mlkit.barcode)
    implementation(libs.zxing.core)
    implementation("com.google.android.gms:play-services-code-scanner:16.1.0")
    // 7.1.2: Notificaciones Push FCM
    implementation(platform(libs.firebase.bom))
    implementation(libs.firebase.messaging)

    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(libs.play.billing)
    testImplementation("org.json:json:20240303")
    androidTestImplementation(libs.androidx.test.ext)
    // testInstrumentationRunner apunta a AndroidJUnitRunner: debe estar en el APK de tests.
    androidTestImplementation("androidx.test:runner:1.6.2")
}
