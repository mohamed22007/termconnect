#!/usr/bin/env bash
# Usage : verifier-apk.sh termconnect.apk 0.2.0 2000 [apk-de-la-version-precedente]
# Vérifie la signature, les numéros, Android 15 au minimum et la cible 36. Avec un ancien APK, vérifie aussi que la clé est la même.
set -euo pipefail
apk="$1" version="$2" code="$3" ancien="${4:-}"
outils="$ANDROID_HOME/build-tools/36.1.0"

certificat() {
  "$outils/apksigner" verify --print-certs "$1" | grep -m1 -oE 'certificate SHA-256 digest: [0-9a-f]{64}'
}

nouveau_certificat="$(certificat "$apk")" || { echo "::error::L'APK n'est pas signé correctement."; exit 1; }

infos="$("$outils/aapt2" dump badging "$apk")"
for attendu in "versionCode='$code'" "versionName='$version'" "minSdkVersion:'35'" "targetSdkVersion:'36'"; do
  if ! grep -qF "$attendu" <<< "$infos"; then
    echo "::error::L'APK ne contient pas $attendu."
    exit 1
  fi
done

if [[ -n "$ancien" ]] && [[ "$(certificat "$ancien")" != "$nouveau_certificat" ]]; then
  echo "::error::La clé de signature a changé : Android refuserait la mise à jour. Remettre la clé d'origine dans les secrets."
  exit 1
fi
echo "APK $version ($code) signé et vérifié."
