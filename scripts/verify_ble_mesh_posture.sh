#!/usr/bin/env bash
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

# T-04/B2-4: verificación estática de postura de BleMeshService en manifest main.
MANIFEST="android/app/src/main/AndroidManifest.xml"
if [ ! -f "$MANIFEST" ]; then echo "FAIL: falta $MANIFEST"; exit 1; fi

if python3 - "$MANIFEST" <<'PY'
import sys
import xml.etree.ElementTree as ET

ANDROID_NS = '{http://schemas.android.com/apk/res/android}'
TARGET_NAMES = {
    '.core.mesh.BleMeshService',
    'com.rutabikersync.app.core.mesh.BleMeshService',
}
root = ET.parse(sys.argv[1]).getroot()
matches = [
    elem for elem in root.iter('service')
    if elem.attrib.get(f'{ANDROID_NS}name') in TARGET_NAMES
]
if not matches:
    sys.exit(1)
for elem in matches:
    exported = elem.attrib.get(f'{ANDROID_NS}exported')
    if exported is None or exported.lower() != 'false':
        sys.exit(1)
sys.exit(0)
PY
then
  echo "OK: BleMeshService exported=false"
  exit 0
else
  echo 'FAIL: BleMeshService debe estar exported="false"'
  exit 1
fi
