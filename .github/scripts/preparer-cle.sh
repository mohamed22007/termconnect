#!/usr/bin/env bash
# Usage : preparer-cle.sh fichier-de-sortie
# Écrit la clé reçue dans ANDROID_KEYSTORE_BASE64 et vérifie qu'elle s'ouvre.
# N'affiche jamais la clé ni le mot de passe.
set -euo pipefail
umask 077
sortie="$1"

manquants=()
for nom in ANDROID_KEYSTORE_BASE64 ANDROID_KEYSTORE_PASSWORD; do
  [[ -n "${!nom:-}" ]] || manquants+=("$nom")
done
if ((${#manquants[@]})); then
  echo "::error::Secret GitHub manquant : ${manquants[*]}. À ajouter dans Settings > Secrets and variables > Actions."
  exit 1
fi

if ! printf '%s' "$ANDROID_KEYSTORE_BASE64" | base64 --decode --ignore-garbage > "$sortie" 2>/dev/null; then
  echo "::error::Le secret ANDROID_KEYSTORE_BASE64 n'est pas un fichier encodé en base64."
  exit 1
fi
if ! keytool -list -keystore "$sortie" -storepass:env ANDROID_KEYSTORE_PASSWORD -alias termconnect > /dev/null 2>&1; then
  echo "::error::La clé ne s'ouvre pas : vérifier ANDROID_KEYSTORE_BASE64, ANDROID_KEYSTORE_PASSWORD et l'alias « termconnect »."
  exit 1
fi
