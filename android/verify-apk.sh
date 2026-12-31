#!/bin/bash
set -euo pipefail
apk=${1:?supply release APK}
tools=${ANDROID_HOME:-$HOME/Android/Sdk}/build-tools/36.0.0
test -s "$apk" || { echo 'Missing APK'; exit 1; }
"$tools/zipalign" -c -P 16 4 "$apk"
badging=$("$tools/aapt" dump badging "$apk")
grep -q "^package: name='org.schwier.leoposta'" <<<"$badging"
grep -q "^sdkVersion:'29'" <<<"$badging"
grep -q "^launchable-activity:" <<<"$badging"
permissions=$("$tools/aapt" dump permissions "$apk")
grep -Fxq "uses-permission: name='android.permission.ACCESS_NETWORK_STATE'" <<<"$permissions" || {
    echo 'Missing ACCESS_NETWORK_STATE for persisted delivery, mail checks and snoozing'
    exit 1
}
if grep -Eq 'application-debuggable|google.android.gms|firebase|uses-permission: name=.android.permission.(READ_EXTERNAL_STORAGE|MANAGE_EXTERNAL_STORAGE)' <<<"$badging"; then exit 1; fi
manifest=$("$tools/aapt" dump xmltree "$apk" AndroidManifest.xml)
grep -Eq 'android:launchMode.*0x2$' <<<"$manifest"
if result=$("$tools/apksigner" verify "$apk" 2>&1); then
    echo 'Unexpected signature'
    exit 1
fi
grep -q 'DOES NOT VERIFY' <<<"$result" || { echo "$result"; exit 1; }
python3 - "$apk" <<'PY'
import sys, zipfile, re
with zipfile.ZipFile(sys.argv[1]) as z:
    assert z.testzip() is None
    assert not any(re.match(r'META-INF/.*\.(RSA|DSA|EC|SF)$', n, re.I) for n in z.namelist())
    for name in z.namelist():
        if re.fullmatch(r'classes[0-9]*\.dex', name):
            dex = z.read(name)
            assert b'Lcom/google/android/gms/' not in dex
            assert b'Lcom/google/firebase/' not in dex
    z.fp.seek(z.start_dir-16)
    assert z.fp.read(16) != b'APK Sig Block 42'
    assert {n.split('/')[1] for n in z.namelist() if n.startswith('lib/') and n.endswith('.so')} == {'arm64-v8a', 'x86_64'}
    for arch in ['arm64-v8a','x86_64']:
        assert f'lib/{arch}/libleoposta_core.so' in z.namelist()
PY
sha256sum "$apk"
