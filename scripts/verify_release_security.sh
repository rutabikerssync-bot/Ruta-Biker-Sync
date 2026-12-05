#!/usr/bin/env bash
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

fail() { echo "FAIL: $*" >&2; exit 1; }
ok() { echo "OK: $*"; }

# verify_release_security (.sh) - T-01..T-08 (condición 5)
# Reglas de aceptación (explícitas):
# 1) manifest fusionado standardRelease SIN usesCleartextTraffic="true" -> PASS
# 2) manifest fusionado CON networkSecurityConfig="@xml/network_security_config" -> PASS
# 3) BleMeshService presente Y exported="false" -> PASS; si aparece con exported="true" o sin exported -> FAIL
# 4) EmergencyLockScreenActivity presente Y exported="false" -> PASS; ídem
# 5) BASE_URL: PASS_REAL (https y sin example.invalid/TODO_EXTERNAL/localhost/.invalid/pending), FAIL_PLACEHOLDER (marcadores), FAIL_INSEGURO (no https)
# 6) grep de StrongLeaderPass!2026/StrongMemberPass!2026 en src/main y en outputs/apk = 0 -> PASS
# Debe FALLAR si falta manifest o BuildConfig (sin falso verde por ausencia de artefacto).

mapfile -t MERGED < <(find android/app/build -type f -name "AndroidManifest.xml" -path "*standardRelease*" \( -path "*merged_manifest*" -o -path "*merged_manifests*" \) 2>/dev/null | sort -u || true)
[ ${#MERGED[@]} -gt 0 ] || fail "falta manifest fusionado de standardRelease. Genera el build/manifest primero (artefacto requerido, sin falso verde)."

for mf in "${MERGED[@]}"; do
  grep -Eq 'android:usesCleartextTraffic[[:space:]]*=[[:space:]]*"true"' "$mf" && fail "cleartext habilitado en $mf"
  grep -Eq 'android:networkSecurityConfig[[:space:]]*=[[:space:]]*"@xml/network_security_config"' "$mf" || fail "networkSecurityConfig ausente o incorrecto en $mf"
done
ok "sin cleartext y networkSecurityConfig presente en manifest(s) fusionado(s) standardRelease"

check_component() {
  local display="$1" tag="$2"; shift 2
  local names=("$@")
  local rc=0
  python3 - "$display" "$tag" "${MERGED[@]}" -- "${names[@]}" <<'PY' || rc=$?
import sys
import xml.etree.ElementTree as ET

ANDROID_NS = '{http://schemas.android.com/apk/res/android}'
display = sys.argv[1]
tag = sys.argv[2]
args = sys.argv[3:]
sep = args.index('--')
mfs = args[:sep]
names = set(args[sep + 1:])

found = ok = bad = False
for mf in mfs:
    root = ET.parse(mf).getroot()
    for elem in root.iter(tag):
        comp_name = elem.attrib.get(f'{ANDROID_NS}name')
        if comp_name not in names:
            continue
        found = True
        exported = elem.attrib.get(f'{ANDROID_NS}exported')
        if exported is not None and exported.lower() == 'false':
            ok = True
        else:
            bad = True
if not found:
    print('NF')
    sys.exit(10)
if bad:
    print('BAD')
    sys.exit(11)
if not ok:
    print('NOK')
    sys.exit(12)
print('OK')
PY
  case $rc in
    0) ok "$display presente y exported=false" ;;
    10) fail "$display no encontrado en manifests fusionados standardRelease" ;;
    11) fail "$display aparece con exported=\"true\" o sin exported en manifest fusionado" ;;
    12) fail "$display no está exported=\"false\" en manifests fusionados standardRelease" ;;
    *) fail "$display: error de verificación ($rc)" ;;
  esac
}

check_component "BleMeshService" "service" ".core.mesh.BleMeshService" "com.rutabikersync.app.core.mesh.BleMeshService"
check_component "EmergencyLockScreenActivity" "activity" ".feature.sos.EmergencyLockScreenActivity" "com.rutabikersync.app.feature.sos.EmergencyLockScreenActivity"

BC="android/app/build/generated/source/buildConfig/standard/release/com/rutabikersync/app/BuildConfig.java"
[ -f "$BC" ] || fail "falta BuildConfig de standardRelease ($BC). Artefacto requerido, sin falso verde."
BASE_URL_VAL=$(sed -n 's/.*String[[:space:]]\+BASE_URL[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' "$BC" | head -n1)
[ -n "$BASE_URL_VAL" ] || fail "FAIL_INSEGURO: BASE_URL no encontrada en BuildConfig standardRelease"
echo "$BASE_URL_VAL" | grep -Eq '^https://' || fail "FAIL_INSEGURO: BASE_URL release no empieza por https:// (esquema no TLS). Actual=$BASE_URL_VAL"
if echo "$BASE_URL_VAL" | grep -Eiq 'example\.invalid|TODO_EXTERNAL|localhost|\.invalid|pending'; then
  fail "FAIL_PLACEHOLDER: BASE_URL release es placeholder, falta URL_PROD real (.invalid/pending/TODO_EXTERNAL/example.invalid/localhost no permitidos). Actual=$BASE_URL_VAL"
fi
ok "PASS_REAL: BASE_URL release https sin placeholders"

if grep -RIn --exclude-dir=build --include='*.kt' --include='*.java' --include='*.xml' -e "StrongLeaderPass!2026" -e "StrongMemberPass!2026" android/app/src/main >/dev/null 2>&1; then
  fail "credenciales seed encontradas en src/main"
fi
if [ -d "android/app/build/outputs/apk" ] && grep -Rla -e "StrongLeaderPass!2026" -e "StrongMemberPass!2026" android/app/build/outputs/apk >/dev/null 2>&1; then
  fail "credenciales seed encontradas en outputs/apk"
fi
ok "sin credenciales seed en src/main y outputs/apk"

echo "verify_release_security: PASS"
