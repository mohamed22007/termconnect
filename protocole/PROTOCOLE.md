# Protocole de Term Connect, version 1

Le laptop (TypeScript) et l'app (Kotlin) suivent ce document. `exemples/*.json` contient les exemples de référence, lus par les tests des deux côtés. `node protocole/generer.mjs` les recrée.

Binaire dans du JSON : base64url sans `=`. Identifiants : 16 octets aléatoires. Dates : secondes Unix. Nombres binaires : gros-boutistes.

## 1. Rendez-vous (MQTT)

- Chaque appareil se connecte à **tous** les serveurs de la liste `rdv` en même temps, publie sur tous, et ignore les doublons.
- WebSocket chiffré (`wss://…/mqtt`), QoS 0, jamais `retain`, identifiant MQTT aléatoire à chaque connexion.
- Clés et sujets : HKDF-SHA256(secret de 32 octets, sel vide, étiquette, longueur).

| Étiquette | Longueur | Donne |
| --- | --- | --- |
| `tc1/cle/vers-laptop`, `tc1/cle/vers-telephone` | 32 | Clé AES-256, une par sens |
| `tc1/sujet/vers-laptop`, `tc1/sujet/vers-telephone` | 16 | Sujet MQTT, en hexadécimal minuscule |

Enveloppe : `octet 1 (version)` + `nonce, 12 octets aléatoires` + `AES-256-GCM(JSON UTF-8)`, étiquette de 16 octets à la fin. Données liées : `tc1|<sujet>`. Taille maximale : 16 Kio. Message illisible : ignoré sans réponse.

Champs communs : `id` (unique par message), `essai` (un par tentative), `type`.

| Type | Sens | Autres champs |
| --- | --- | --- |
| `offre` | téléphone → laptop | `sdp` |
| `reponse` | laptop → téléphone | `sdp` |
| `candidat` | les deux | `candidat`, `mid` |
| `rappel` | laptop → téléphone | aucun. « Refais une offre. » `essai` est quelconque |
| `refus` | laptop → téléphone | `raison` : `revoque`, `deja_utilise`, `expire`, `version` |

- L'offre est renvoyée avec le même `id` toutes les 3 s jusqu'à la réponse. `id` déjà vu : le laptop renvoie la même réponse, sans la retraiter.
- Un `candidat` arrivé avant le SDP distant est gardé, puis ajouté. Un autre `essai` que le courant est ignoré.
- Une offre ne ferme jamais le tunnel actif.
- STUN : `stun.cloudflare.com:3478`, `stun.l.google.com:19302`. Réglage `turn` vide, ignoré en v1.

## 2. QR code

`TC1:` suivi d'un JSON compact :

| Champ | Contenu |
| --- | --- |
| `laptop` | Identifiant du laptop |
| `secret` | 32 octets, usage unique |
| `cert` | SHA-256 du certificat WebRTC (DER) de cet appairage |
| `ssh` | SHA-256 de la clé publique SSH ed25519 du laptop (le blob décodé, comme `ssh-keygen -l`) |
| `fin` | Heure d'expiration |
| `rdv` | `[{"url":"wss://…","utilisateur":"…","motdepasse":"…"}]`, les deux derniers sont facultatifs |

Autre préfixe : « Ce n'est pas un code Term Connect ». `TC` + autre version : « Mettez l'app à jour ».

## 3. Appairage

Le téléphone crée un canal WebRTC fiable nommé `appairage`. Un message = un texte JSON. Il ne donne jamais accès à SSH.

| Ordre | Sens | Message |
| --- | --- | --- |
| 1 | T → L | `{"type":"demande","nom":"Pixel 9","cle":"ssh-ed25519 AAAA…"}` |
| 2 | L → T | `{"type":"code","code":"0427"}` |
| 3 | L → T | `{"type":"accepte","telephone":id,"secret":…,"utilisateur":"mohamed","laptop":"nom"}` ou `{"type":"refuse","raison":"non"\|"delai"\|"expire"}` |
| 4 | T → L | `{"type":"enregistre"}` |
| 5 | L → T | `{"type":"actif"}` |

- Le téléphone vérifie l'empreinte du certificat DTLS distant : elle doit être `cert`.
- Usage unique : le code est réservé à la première offre valable (empreinte DTLS du téléphone). Le même téléphone garde son certificat et peut réessayer. Un autre reçoit `deja_utilise`, sans question sur le laptop.
- `nom` : 40 caractères au plus, caractères de contrôle retirés par le laptop. `cle` : ed25519 valide, sans commentaire, sinon refus.
- Question sur le laptop : 2 min au plus. Accès actif après `enregistre` ; sans lui en 30 s, tout est retiré.
- Secret du QR désactivé après usage ou 5 min, gardé 10 min pour répondre `expire` ou `deja_utilise`.

## 4. Lien

Le téléphone crée un canal WebRTC fiable et ordonné nommé `lien`. Une trame = 1 message binaire = 1 octet de type + contenu, 16 Kio au plus.

| Type | Contenu |
| --- | --- |
| 1 `BONJOUR` | JSON : `version` (1), `telephone`, `lien`, `tunnel` (entier, augmente à chaque tunnel), `mode` (`nouveau`, `reprise`), `recu` (octets reçus à la suite) |
| 2 `DONNEES` | position du premier octet (u64) + octets SSH |
| 3 `RECU` | nombre d'octets reçus à la suite (u64), tous les 64 Kio ou 200 ms |
| 4 `PING`, 5 `PONG` | vide. PING toutes les 5 s |
| 6 `REGLAGE` | JSON : `delai` en secondes, de 60 à 3600. Envoyé par le téléphone après chaque BONJOUR et à chaque changement |
| 7 `FIN` | JSON : `raison` : `stop`, `revoque`, `delai`, `utilisateur`, `lien_inconnu` |

- Le téléphone envoie `BONJOUR` en premier, le laptop répond `BONJOUR` avec son `recu`, ou `FIN`. Aucune autre trame avant.
- Chaque côté renvoie à partir du `recu` de l'autre. Octets en double ignorés. Un trou dans les positions = erreur : fermer ce tunnel et reprendre.
- Au plus 4 Mio envoyés sans `RECU` : au-delà, arrêter de lire la source. Ne jamais jeter un octet.
- Le plus grand `tunnel` gagne. L'ancien est fermé après la reprise réussie.
- Tunnel mort : 15 s sans rien recevoir. Lien mort : `delai` écoulé depuis la mort du dernier tunnel (300 s par défaut).
- Le laptop ouvre `127.0.0.1:22` seulement après un `BONJOUR` `nouveau`. Le téléphone est reconnu par le secret qui a protégé l'offre ; un autre `telephone` est refusé.
- Essais du téléphone : tout de suite, puis après 2, 5, 10, 15 s, puis toutes les 15 s.

## 5. Commandes du laptop utilisées par l'app (dans SSH)

Une ligne = un JSON. L'app n'appelle jamais tmux.

| Commande | Effet |
| --- | --- |
| `termconnect list --json --suivre` | Une ligne `{"terminaux":[{"id":"$3","nom":"…","dossier":"/…","commande":"bash","libre":true,"attaches":1}]}` au début, puis à chaque changement |
| `termconnect _nouveau` | Crée un terminal dans le dossier personnel, et l'affiche dans une fenêtre du PC si une session graphique est ouverte. Répond `{"id":"$4"}` |
| `termconnect _attacher <id>` | À lancer avec un pty : affiche le terminal. Code 3 : terminal inconnu ou fermé |
| `termconnect _historique <id>` | `{"plein":false,"lignes":"…"}` : les 2000 dernières lignes sorties par le haut de l'écran, avec leurs couleurs, en gzip puis base64. `plein` : une application (vim, less) gère l'écran ou la souris, `lignes` est vide. Un laptop en 0.3.0 ne répond rien |
| `termconnect _fermer <id> [--forcer]` | `{"ferme":true}` ou `{"ferme":false,"commande":"npm"}` si une commande tourne |
| `termconnect _suivi` | Canal permanent, dans les deux sens, voir plus bas. `<id du téléphone>` en argument |

`_suivi`, laptop → app : `{"type":"fichier","id":…,"chemin":…,"nom":…,"taille":…,"date":…}`, `{"type":"annule","id":…}`, `{"type":"nomme","id":…,"nom":…}`, `{"type":"erreur","id":…,"raison":…}`.

`_suivi`, app → laptop :

- fichier reçu avec `send` : `{"type":"progression","id":…,"octets":…}`, `{"type":"fini","id":…}`, `{"type":"echec","id":…,"raison":…}` ;
- envoi vers le laptop : `{"type":"temporaire","id":…,"chemin":"/dossier/.nom.<id>.termconnect-part"}` **avant** d'écrire, puis `{"type":"nommer","id":…,"nom":"photo.jpg"}` à la fin. Le laptop répond `nomme` avec le vrai nom, ou `erreur`. `{"type":"abandon","id":…}` efface la partie envoyée.
