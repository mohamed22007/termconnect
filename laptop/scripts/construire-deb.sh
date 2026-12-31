#!/usr/bin/env bash
# Construit dist/termconnect.deb. Le numéro vient de TERMCONNECT_VERSION.
# Le paquet ne contient aucun script d'installation : il ne change aucun réglage du système.
set -euo pipefail
cd "$(dirname "$0")/.."

# Ne pas ajouter openssh-server : son installation ouvre le port 22 sur le réseau. « termconnect setup » s'en chargera.
version="${TERMCONNECT_VERSION:-0.0.0}"
racine=dist/paquet

rm -rf dist
npx --no-install esbuild src/cli.ts \
  --bundle --platform=node --target=node22 --format=cjs \
  --define:__VERSION__="\"$version\"" \
  --banner:js='#!/usr/bin/node' \
  --outfile=dist/termconnect

install -d -m 755 "$racine" "$racine/DEBIAN" "$racine/usr" "$racine/usr/bin"
install -m 755 dist/termconnect "$racine/usr/bin/termconnect"
cat > "$racine/DEBIAN/control" <<CONTROL
Package: termconnect
Version: $version
Architecture: all
Maintainer: mohamed22007 <mohamed22007@users.noreply.github.com>
Depends: nodejs (>= 22)
Section: net
Priority: optional
Homepage: https://github.com/mohamed22007/termconnect
Description: Terminaux et fichiers du laptop depuis un téléphone Android
 Programme du laptop pour l'application Term Connect.
CONTROL
chmod 644 "$racine/DEBIAN/control"

dpkg-deb --root-owner-group --build "$racine" dist/termconnect.deb
