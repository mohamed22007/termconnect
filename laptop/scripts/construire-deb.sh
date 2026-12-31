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
  --bundle --platform=node --target=node22 --format=cjs --external:node-datachannel \
  --metafile=dist/contenu.json \
  --define:__VERSION__="\"$version\"" \
  --banner:js='#!/usr/bin/node' \
  --outfile=dist/termconnect.cjs

install -d -m 755 "$racine" "$racine/DEBIAN" "$racine/usr" "$racine/usr/bin"
install -d -m 755 "$racine/usr/lib" "$racine/usr/lib/termconnect"
install -m 755 dist/termconnect.cjs "$racine/usr/lib/termconnect/termconnect.cjs"
ln -s ../lib/termconnect/termconnect.cjs "$racine/usr/bin/termconnect"
install -d -m 755 "$racine/usr/lib/systemd" "$racine/usr/lib/systemd/user"
install -m 644 systeme/termconnect.service "$racine/usr/lib/systemd/user/termconnect.service"

# WebRTC est une bibliothèque compilée : elle ne peut pas entrer dans le fichier unique.
natif=@node-datachannel/linux-x64-gnu
for module in node-datachannel/package.json node-datachannel/LICENSE node-datachannel/dist/cjs/lib \
  detect-libc/package.json detect-libc/LICENSE detect-libc/lib "$natif"; do
  mkdir -p "$racine/usr/lib/termconnect/node_modules/$(dirname "$module")"
  cp -r "node_modules/$module" "$racine/usr/lib/termconnect/node_modules/$module"
done
chmod -R u=rwX,go=rX "$racine/usr/lib/termconnect/node_modules"
install -m 755 systeme/reglage-ssh "$racine/usr/lib/termconnect/reglage-ssh"
install -d -m 755 "$racine/usr/share" "$racine/usr/share/termconnect"
install -m 644 systeme/terminal.bash systeme/tmux.conf "$racine/usr/share/termconnect/"
install -m 755 systeme/prerm "$racine/DEBIAN/prerm"

# Licences des bibliothèques livrées.
install -d -m 755 "$racine/usr/share/doc" "$racine/usr/share/doc/termconnect"
node scripts/licences.mjs dist/contenu.json node-datachannel detect-libc > "$racine/usr/share/doc/termconnect/copyright"
chmod 644 "$racine/usr/share/doc/termconnect/copyright"

cat > "$racine/DEBIAN/control" <<CONTROL
Package: termconnect
Version: $version
Architecture: amd64
Maintainer: mohamed22007 <mohamed22007@users.noreply.github.com>
Depends: nodejs (>= 22), openssl, tmux
Section: net
Priority: optional
Homepage: https://github.com/mohamed22007/termconnect
Description: Terminaux et fichiers du laptop depuis un téléphone Android
 Programme du laptop pour l'application Term Connect.
CONTROL
chmod 644 "$racine/DEBIAN/control"

dpkg-deb --root-owner-group --build "$racine" dist/termconnect.deb
