package io.github.mohamed22007.termconnect.moteur

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Bundle
import android.os.Environment
import android.os.ParcelFileDescriptor
import android.os.StatFs
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import com.jcraft.jsch.ChannelSftp
import com.jcraft.jsch.SftpATTRS
import com.jcraft.jsch.SftpException
import com.jcraft.jsch.SftpProgressMonitor
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.OutputStream
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import org.json.JSONArray
import org.json.JSONObject

/** Un transfert, avec les noms de champs de moteur.ts. */
private class Transfert(val id: String, val sens: String, val nom: String, @Volatile var taille: Long, val demandeParLaptop: Boolean = false) {
    @Volatile var octets = 0L
    @Volatile var etat = "en_cours"
    @Volatile var erreur: CodeErreur? = null
    var dernierEvenement = 0L
    /** Réponse du laptop à `nommer`. */
    val nomme = CompletableFuture<String>()

    fun json(): JSONObject = JSONObject().put("id", id).put("sens", sens).put("nom", nom).put("octets", octets)
        .put("taille", taille).put("etat", etat).putOpt("erreur", erreur?.name)
}

private class Annule : Exception()

/** Fichiers du laptop par SFTP, et transferts dans les deux sens. */
class Fichiers(
    private val contexte: Context,
    private val emettre: (String, JSONObject) -> Unit,
    /** Un transfert vient de se terminer. */
    private val surFin: () -> Unit,
) {
    /** Un seul transfert à la fois, dans l'ordre : le terminal garde de la place. */
    private val file = Executors.newSingleThreadExecutor()
    private val transferts = LinkedHashMap<String, Transfert>()

    /** Efface les fichiers incomplets laissés par un arrêt brutal de l'app. */
    fun nettoyer() {
        val choix = Bundle().apply { putInt(MediaStore.QUERY_ARG_MATCH_PENDING, MediaStore.MATCH_ONLY) }
        contexte.contentResolver.query(TELECHARGEMENTS, arrayOf(MediaStore.MediaColumns._ID), choix, null)?.use { c ->
            while (c.moveToNext()) contexte.contentResolver.delete(Uri.withAppendedPath(TELECHARGEMENTS, c.getString(0)), null, null)
        }
    }

    val enCours get() = synchronized(transferts) { transferts.values.any { it.etat == "en_cours" } }

    fun liste(): JSONObject = synchronized(transferts) { JSONObject().put("transferts", JSONArray(transferts.values.map { it.json() })) }

    fun annuler(id: String) {
        val t = synchronized(transferts) { transferts[id] } ?: throw Erreur(CodeErreur.introuvable)
        conclure(t, "annule")
    }

    fun toutOublier() = synchronized(transferts) {
        transferts.values.forEach { if (it.etat == "en_cours") it.etat = "annule" }
        transferts.clear()
    }

    fun lister(ssh: Ssh, chemin: String?): JSONObject = avecSftp(ssh) { sftp ->
        val absolu = sftp.realpath(chemin ?: ".") // seule méthode sans jokers
        val elements = JSONArray()
        for (e in sftp.ls(quoter(absolu))) {
            if (e.filename == "." || e.filename == "..") continue
            var a = e.attrs
            // Un lien vers un dossier s'ouvre comme un dossier. Un lien cassé reste « autre ».
            if (a.isLink) a = runCatching { sftp.stat(quoter("$absolu/${e.filename}")) }.getOrDefault(a)
            val type = if (a.isDir) "dossier" else if (a.isReg) "fichier" else "autre"
            elements.put(JSONObject().put("nom", e.filename).put("type", type).put("taille", a.size).put("date", a.mTime.toLong() and 0xffffffffL))
        }
        JSONObject().put("chemin", absolu).put("elements", elements)
    }

    // Vers le téléphone

    fun telecharger(connexion: Connexion, ssh: Ssh, suivi: Suivi, chemin: String): String {
        val a = avecSftp(ssh) { it.stat(quoter(chemin)) }
        if (!a.isReg) throw Erreur(CodeErreur.introuvable)
        if (a.size > placeLibre()) throw Erreur(CodeErreur.plus_de_place)
        val t = Transfert(nouvelId(), "vers_telephone", chemin.substringAfterLast('/'), a.size)
        lancer(t, connexion, suivi) { recevoir(t, connexion, suivi, chemin) }
        return t.id
    }

    /** Message reçu par le canal de suivi. */
    fun surSuivi(connexion: Connexion, suivi: Suivi, m: JSONObject) {
        val id = m.optString("id")
        // Coupé pour de bon la dernière fois : il recommence à zéro.
        val connu = synchronized(transferts) { transferts[id] }?.takeIf { it.erreur != CodeErreur.transfert_interrompu }
        when (m.optString("type")) {
            // Répété à chaque reconnexion : le transfert en cours continue, le résultat est redit.
            "fichier" -> if (connu == null) {
                val t = Transfert(id, "vers_telephone", m.getString("nom").substringAfterLast('/'), m.getLong("taille"), demandeParLaptop = true)
                lancer(t, connexion, suivi) {
                    if (t.taille > placeLibre()) throw Erreur(CodeErreur.plus_de_place)
                    recevoir(t, connexion, suivi, m.getString("chemin"))
                }
            } else if (connu.etat != "en_cours") {
                direResultat(connu, suivi)
            }
            "annule" -> if (connu?.demandeParLaptop == true) conclure(connu, "annule")
            "nomme" -> connu?.nomme?.complete(m.optString("nom"))
            "erreur" -> connu?.nomme?.completeExceptionally(Erreur(code(m.optString("raison"))))
        }
    }

    private fun recevoir(t: Transfert, connexion: Connexion, suivi: Suivi, chemin: String) {
        val resolveur = contexte.contentResolver
        val extension = t.nom.substringAfterLast('.', "").lowercase()
        val uri = resolveur.insert(
            TELECHARGEMENTS,
            ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, t.nom)
                put(MediaStore.MediaColumns.MIME_TYPE, MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension) ?: "application/octet-stream")
                put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            },
        ) ?: throw Erreur(CodeErreur.interne)
        try {
            resolveur.openFileDescriptor(uri, "rw")!!.use { d ->
                FileOutputStream(d.fileDescriptor).use { fichier ->
                    copierVersTelephone(t, connexion, suivi, chemin, fichier)
                    fichier.fd.sync()
                }
            }
            // Le fichier devient visible. Si le nom existe, Android ajoute un numéro.
            resolveur.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
        } catch (e: Exception) {
            resolveur.delete(uri, null, null)
            throw e
        }
    }

    private fun copierVersTelephone(t: Transfert, connexion: Connexion, suivi: Suivi, chemin: String, fichier: FileOutputStream) {
        var date = -1
        var panneLocale: IOException? = null
        val ecriture = object : OutputStream() {
            override fun write(b: Int) = write(byteArrayOf(b.toByte()), 0, 1)
            override fun write(b: ByteArray, debut: Int, n: Int) =
                try { fichier.write(b, debut, n) } catch (e: IOException) { panneLocale = e; throw e }
        }
        while (true) {
            val ssh = connexion.attendreSsh() ?: throw Erreur(CodeErreur.transfert_interrompu)
            verifier(t)
            try {
                avecSftp(ssh) { sftp ->
                    val a = sftp.stat(quoter(chemin))
                    if (t.octets > 0 && (a.size != t.taille || a.mTime != date)) {
                        // Le fichier a changé pendant la coupure : tout reprendre.
                        fichier.channel.truncate(0)
                        t.octets = 0
                    }
                    t.taille = a.size
                    date = a.mTime
                    sftp.get(quoter(chemin), ecriture, progression(t, suivi, dejaCompte = t.octets), ChannelSftp.RESUME, t.octets)
                    verifier(t)
                    // Même taille et même date qu'au début : sinon, deux versions sont peut-être mélangées.
                    val fin = sftp.stat(quoter(chemin))
                    if (t.octets != fin.size || fin.mTime != date) throw IOException("fichier incomplet ou changé")
                }
                t.taille = t.octets
                return
            } catch (e: Exception) {
                if (panneLocale != null) throw Erreur(CodeErreur.plus_de_place)
                reprendreOuEchouer(t, ssh, e)
            }
        }
    }

    // Vers le laptop

    /** `uri` : choisi par l'utilisateur dans le sélecteur d'Android. */
    fun envoyer(connexion: Connexion, ssh: Ssh, suivi: Suivi, dossier: String, uri: Uri): String {
        var nom = "fichier"
        var annoncee = -1L
        contexte.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null)?.use { c ->
            if (c.moveToFirst()) {
                c.getString(0)?.let { nom = it }
                if (!c.isNull(1)) annoncee = c.getLong(1)
            }
        }
        // Ouvert tout de suite : le droit de lire ce fichier disparaît avec l'écran.
        val source = contexte.contentResolver.openFileDescriptor(uri, "r") ?: throw Erreur(CodeErreur.introuvable)
        val taille = if (source.statSize >= 0) source.statSize else maxOf(annoncee, 0)
        val libre = avecSftp(ssh) { sftp -> runCatching { sftp.statVFS(quoter(dossier)).availForNonRoot * 1024 }.getOrDefault(Long.MAX_VALUE) }
        if (taille > libre) {
            source.close()
            throw Erreur(CodeErreur.plus_de_place)
        }
        val t = Transfert(nouvelId(), "vers_laptop", nomPourLaptop(nom), taille)
        lancer(t, connexion, suivi) { source.use { copierVersLaptop(t, connexion, suivi, dossier, it) } }
        return t.id
    }

    private fun copierVersLaptop(t: Transfert, connexion: Connexion, suivi: Suivi, dossier: String, source: ParcelFileDescriptor) {
        val court = t.nom.toByteArray().let { if (it.size <= 200) t.nom else String(it, 0, 200).trimEnd('\uFFFD') }
        val temporaire = "${dossier.trimEnd('/')}/.$court.${t.id}.termconnect-part"
        val entree = FileInputStream(source.fileDescriptor)
        var commence = false
        suivi.annoncer(t.id, JSONObject().put("type", "temporaire").put("id", t.id).put("chemin", temporaire))
        try {
            while (true) {
                val ssh = connexion.attendreSsh() ?: throw Erreur(CodeErreur.transfert_interrompu)
                verifier(t)
                try {
                    if (!suivi.attendre(ssh)) throw IOException("pas de suivi")
                    // Le laptop a noté le fichier temporaire, ou l'a refusé, avant sa création.
                    if (t.nomme.isCompletedExceptionally) nomDonne(t)
                    avecSftp(ssh) { sftp ->
                        val deja = if (commence) tailleOuZero(sftp, temporaire) else 0
                        if (commence || deja > 0) entree.channel.position(deja)
                        t.octets = deja
                        commence = true
                        sftp.put(entree, quoter(temporaire), progression(t, suivi), if (deja > 0) ChannelSftp.APPEND else ChannelSftp.OVERWRITE)
                        verifier(t)
                        if (sftp.stat(quoter(temporaire)).size != t.octets) throw IOException("fichier incomplet")
                    }
                    break
                } catch (e: Exception) {
                    if (e is SftpException && e.id == ChannelSftp.SSH_FX_FAILURE && ssh.vivante && laptopPlein(ssh, dossier)) {
                        throw Erreur(CodeErreur.plus_de_place)
                    }
                    reprendreOuEchouer(t, ssh, e)
                }
            }
            t.taille = t.octets
            suivi.annoncer(t.id, JSONObject().put("type", "nommer").put("id", t.id).put("nom", t.nom))
            while (!t.nomme.isDone) {
                verifier(t)
                connexion.attendreSsh() ?: throw Erreur(CodeErreur.transfert_interrompu)
                try { t.nomme.get(1, TimeUnit.SECONDS) } catch (_: TimeoutException) {} catch (_: Exception) {}
            }
            nomDonne(t)
            suivi.oublier(t.id)
        } catch (e: Exception) {
            suivi.oublier(t.id)
            suivi.dire(JSONObject().put("type", "abandon").put("id", t.id))
            throw e
        }
    }

    private fun nomDonne(t: Transfert): String = try {
        t.nomme.get()
    } catch (e: java.util.concurrent.ExecutionException) {
        throw e.cause ?: e
    }

    private fun tailleOuZero(sftp: ChannelSftp, chemin: String): Long = try {
        sftp.stat(quoter(chemin)).size
    } catch (e: SftpException) {
        if (e.id == ChannelSftp.SSH_FX_NO_SUCH_FILE) 0 else throw e
    }

    private fun laptopPlein(ssh: Ssh, dossier: String) =
        runCatching { avecSftp(ssh) { it.statVFS(quoter(dossier)).availForNonRoot < 1024 } }.getOrDefault(false)

    // Commun

    private fun lancer(t: Transfert, connexion: Connexion, suivi: Suivi, travail: () -> Unit) {
        synchronized(transferts) { transferts[t.id] = t }
        emettre("transfert", t.json())
        file.execute {
            try {
                verifier(t)
                travail()
                conclure(t, "fini")
            } catch (_: Annule) {
            } catch (e: Exception) {
                conclure(t, "erreur", (e as? Erreur)?.code ?: (e as? SftpException)?.let(::code) ?: CodeErreur.interne)
            }
            if (t.demandeParLaptop) direResultat(t, suivi)
            surFin()
        }
    }

    private fun direResultat(t: Transfert, suivi: Suivi) = suivi.dire(
        if (t.etat == "fini") JSONObject().put("type", "fini").put("id", t.id)
        else JSONObject().put("type", "echec").put("id", t.id).put("raison", (t.erreur ?: CodeErreur.annule).name),
    )

    private fun conclure(t: Transfert, etat: String, erreur: CodeErreur? = null) {
        synchronized(t) {
            if (t.etat != "en_cours") return
            t.erreur = erreur
            t.etat = etat
        }
        emettre("transfert", t.json())
    }

    private fun verifier(t: Transfert) { if (t.etat == "annule") throw Annule() }

    /** Session SSH perdue : continuer avec la suivante. Sinon, l'erreur est définitive. */
    private fun reprendreOuEchouer(t: Transfert, ssh: Ssh, e: Exception) {
        if (e is Annule || e is Erreur) throw e
        verifier(t)
        if (!ssh.meurt()) throw if (e is SftpException) e else Erreur(CodeErreur.transfert_interrompu)
    }

    private fun progression(t: Transfert, suivi: Suivi, dejaCompte: Long = 0) = object : SftpProgressMonitor {
        /** À la reprise d'un téléchargement, JSch compte aussi ce qui était déjà reçu. */
        private var aIgnorer = dejaCompte
        override fun init(op: Int, source: String?, cible: String?, max: Long) {}
        override fun end() {}
        override fun count(n: Long): Boolean {
            if (aIgnorer > 0) { aIgnorer = 0; return true }
            t.octets += n
            val maintenant = System.nanoTime() / 1_000_000
            if (maintenant - t.dernierEvenement >= 200 && t.etat == "en_cours") {
                t.dernierEvenement = maintenant
                emettre("transfert", t.json())
                if (t.demandeParLaptop) suivi.dire(JSONObject().put("type", "progression").put("id", t.id).put("octets", t.octets))
            }
            return t.etat == "en_cours"
        }
    }

    private fun <T> avecSftp(ssh: Ssh, action: (ChannelSftp) -> T): T {
        val sftp = ssh.sftp()
        try {
            return action(sftp)
        } catch (e: SftpException) {
            throw if (e.id == ChannelSftp.SSH_FX_FAILURE) e else Erreur(code(e))
        } finally {
            sftp.disconnect()
        }
    }

    private fun placeLibre() = StatFs(Environment.getExternalStorageDirectory().path).availableBytes

    private companion object {
        val TELECHARGEMENTS: Uri = MediaStore.Downloads.EXTERNAL_CONTENT_URI

        /** JSch cherche `*` et `?` dans les chemins : ici, ce sont de vrais caractères. */
        fun quoter(chemin: String) = chemin.replace(Regex("[\\\\*?]")) { "\\" + it.value }

        /** Le laptop refuse `..` et les caractères de contrôle dans un nom. */
        fun nomPourLaptop(nom: String) = nom.replace(Regex("[/\\x00-\\x1f\\x7f]"), "_").replace(Regex("\\.{2,}"), ".").ifEmpty { "fichier" }

        fun code(e: SftpException) = when (e.id) {
            ChannelSftp.SSH_FX_PERMISSION_DENIED -> CodeErreur.acces_refuse
            ChannelSftp.SSH_FX_NO_SUCH_FILE -> CodeErreur.introuvable
            else -> CodeErreur.interne
        }

        fun code(raison: String) = CodeErreur.entries.find { it.name == raison } ?: CodeErreur.interne
    }
}
