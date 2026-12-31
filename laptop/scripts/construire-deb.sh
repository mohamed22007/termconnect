#!/usr/bin/env bash
# Construit dist/termconnect.deb. Le numéro vient de TERMCONNECT_VERSION.
# L'installation ne change aucun réglage du système. La désinstallation remet le réglage SSH d'avant.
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
install -d -m 755 "$racine/usr/lib" "$racine/usr/lib/termconnect"
install -m 755 systeme/reglage-ssh "$racine/usr/lib/termconnect/reglage-ssh"
install -d -m 755 "$racine/usr/share" "$racine/usr/share/termconnect"
install -m 644 systeme/terminal.bash systeme/tmux.conf "$racine/usr/share/termconnect/"
install -m 755 systeme/prerm "$racine/DEBIAN/prerm"
cat > "$racine/DEBIAN/control" <<CONTROL
Package: termconnect
Version: $version
Architecture: all
Maintainer: mohamed22007 <mohamed22007@users.noreply.github.com>
Depends: nodejs (>= 22), tmux
Section: net
Priority: optional
Homepage: https://github.com/mohamed22007/termconnect
Description: Terminaux et fichiers du laptop depuis un téléphone Android
 Programme du laptop pour l'application Term Connect.
CONTROL
chmod 644 "$racine/DEBIAN/control"

dpkg-deb --root-owner-group --build "$racine" dist/termconnect.deb
