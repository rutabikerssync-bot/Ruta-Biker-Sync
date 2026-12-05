# Ruta Biker Sync - Script de configuracion de tunel ADB Reverse
# Mapea el puerto 3000 (Backend Fastify) a todos los dispositivos Android conectados por USB

$candidates = @()
if ($env:ANDROID_HOME) {
    $candidates += (Join-Path $env:ANDROID_HOME "platform-tools\adb.exe")
}
if ($env:ANDROID_SDK_ROOT) {
    $candidates += (Join-Path $env:ANDROID_SDK_ROOT "platform-tools\adb.exe")
}
if ($env:LOCALAPPDATA) {
    $candidates += (Join-Path $env:LOCALAPPDATA "Android\Sdk\platform-tools\adb.exe")
}

$adb = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $adb) {
    $adb = "adb"
}

Write-Host "[INFO] Detectando dispositivos Android conectados..." -ForegroundColor Cyan
$rawDevices = & $adb devices
$devices = $rawDevices | Select-String "device$" | ForEach-Object { ($_ -split "`t")[0] }

if (-not $devices) {
    Write-Host "[WARN] No se detectaron dispositivos conectados por ADB." -ForegroundColor Yellow
    exit 0
}

foreach ($dev in $devices) {
    Write-Host "[CONFIG] Configurando tunel 'adb reverse tcp:3000 tcp:3000' en dispositivo $dev..." -ForegroundColor Green
    & $adb -s $dev reverse tcp:3000 tcp:3000
    if ($LASTEXITCODE -eq 0) {
        Write-Host "  [OK] Puerto 3000 enrutado con exito a $dev" -ForegroundColor Green
    } else {
        Write-Host "  [ERROR] Error enrutando puerto en $dev" -ForegroundColor Red
    }
}
Write-Host "[SUCCESS] Enrutamiento ADB Reverse completado." -ForegroundColor Cyan
