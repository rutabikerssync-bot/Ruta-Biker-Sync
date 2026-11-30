# APK de la app (distribución manual)

Aquí se publica el APK que descarga la app cuando recibe un aviso de nueva versión.

- Nombre esperado: `ruta-biker-sync.apk` (debe coincidir con `apkFile` en `../app-release.json`).
- El backend calcula el SHA-256 real del archivo y lo expone en `GET /v1/app/update`.
- Mientras el archivo no exista, `available` es `false`: la app no descarga ni muestra diálogo.
- Esta ruta está excluida de `robots.txt`.
- No subas aquí Credenciales, JSON de service account ni builds de debug.
