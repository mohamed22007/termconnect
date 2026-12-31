#!/usr/bin/env bash
# Usage : signer-apk.sh app-non-signee.apk termconnect.apk
# Secrets lus dans ANDROID_KEYSTORE_BASE64 et ANDROID_KEYSTORE_PASSWORD.
set -euo pipefail
outils="$ANDROID_HOME/build-tools/36.1.0"
dossier="$(mktemp -d)"
trap 'rm -rf "$dossier"' EXIT

"$(dirname "$0")/preparer-cle.sh" "$dossier/cle"
"$outils/zipalign" -f -P 16 4 "$1" "$dossier/aligne.apk"
"$outils/apksigner" sign \
  --ks "$dossier/cle" --ks-key-alias termconnect --ks-pass env:ANDROID_KEYSTORE_PASSWORD \
  --v4-signing-enabled false --out "$2" "$dossier/aligne.apk"
