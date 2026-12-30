#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
export E2E_STACK_ID=87
tmp=$(mktemp -d)
trap 'tests/stack/stack.sh down; rm -f "$tmp"/{key.pem,cert.pem,trust}; rmdir "$tmp"' EXIT
tests/stack/stack.sh up "${1:-slash}"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost -addext subjectAltName=DNS:localhost,IP:127.0.0.1 -keyout "$tmp/key.pem" -out "$tmp/cert.pem" 2>/dev/null
keytool -importcert -noprompt -file "$tmp/cert.pem" -keystore "$tmp/trust" -storepass fixture
libs=${GRADLE_USER_HOME:-$HOME/.gradle}/caches/modules-2/files-2.1
cp=${DAV_CLASSES:-android/app/build/tmp/kotlin-classes/release}
for dep in net.sf.kxml/kxml2/2.3.0 com.squareup.okhttp3/okhttp/4.12.0 com.squareup.okio/okio-jvm/3.6.0 com.sun.mail/android-mail/1.6.7 com.sun.mail/android-activation/1.6.7 org.jsoup/jsoup/1.21.2 org.jetbrains.kotlin/kotlin-stdlib/2.1.21; do
    jars=("$libs/$dep"/*/*.jar)
    cp="$cp:${jars[0]}"
done
NODE_EXTRA_CA_CERTS="$tmp/cert.pem" node android/integration/dav.mjs "$tmp" "$cp"
