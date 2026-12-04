#!/usr/bin/env bash
# Ruta Biker Sync - Script de configuración de túnel ADB Reverse (Bash)
# Mapea el puerto 3000 (Backend Fastify) a todos los dispositivos Android conectados

set -euo pipefail

resolve_adb() {
    if command -v adb &> /dev/null; then
        echo "adb"
        return 0
    fi
    local sdk_dir="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
    if [ -n "$sdk_dir" ] && [ -x "$sdk_dir/platform-tools/adb" ]; then
        echo "$sdk_dir/platform-tools/adb"
        return 0
    fi
    if [ -n "$sdk_dir" ] && [ -x "$sdk_dir/platform-tools/adb.exe" ]; then
        echo "$sdk_dir/platform-tools/adb.exe"
        return 0
    fi
    return 1
}

if ! ADB_CMD="$(resolve_adb)"; then
    echo "ERROR: 'adb' no encontrado en PATH ni en ANDROID_HOME/ANDROID_SDK_ROOT." >&2
    exit 1
fi

echo "🔍 Detectando dispositivos Android conectados..."
DEVICES="$("$ADB_CMD" devices | grep -w "device" | awk '{print $1}' || true)"

if [ -z "$DEVICES" ]; then
    echo "⚠️ No se detectaron dispositivos conectados por ADB."
    exit 0
fi

for DEV in $DEVICES; do
    echo "⚙️ Configurando túnel 'adb reverse tcp:3000 tcp:3000' en dispositivo $DEV..."
    if "$ADB_CMD" -s "$DEV" reverse tcp:3000 tcp:3000; then
        echo "  ✅ Puerto 3000 enrutado con éxito a $DEV"
    else
        echo "  ❌ Error enrutando puerto en $DEV"
    fi
done
echo "🚀 Enrutamiento ADB Reverse completado."
