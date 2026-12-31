package io.github.mohamed22007.termconnect.moteur

import android.annotation.SuppressLint
import android.app.Activity
import android.app.Application
import android.content.Context
import android.net.Uri
import android.os.Bundle
import android.os.SystemClock
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import org.json.JSONObject

/**
 * Le moteur vit aussi longtemps que le processus : l'écran peut disparaître et revenir sans rien couper (AD-3).
 * Son état change seulement sur `fil`. Les méthodes publiques s'appellent depuis un autre fil.
 */
@SuppressLint("StaticFieldLeak") // contexte de l'application, pas d'un écran
object Moteur {
    private lateinit var contexte: Context
    private lateinit var coffre: Coffre
    private lateinit var reseau: Reseau
    private val fil = ScheduledThreadPoolExecutor(1).apply { removeOnCancelPolicy = true }
    private val bassin = Executors.newCachedThreadPool()

    /** Reçoit les événements de moteur.ts. */
    @Volatile var auditeur: ((String, JSONObject) -> Unit)? = null

    private var ouvert = false
    private var lien = "deconnecte"
    private var erreur: CodeErreur? = null
    private var connexion: Connexion? = null
    private var appairage: Appairage? = null
    /** Celle du dernier QR code, tant qu'il n'a pas réussi. */
    private var identite: Appairage.Identite? = null
    private var terminaux: Terminaux? = null
    private var suivi: Suivi? = null
    private lateinit var fichiers: Fichiers
    /** Dernière activité d'un terminal ou d'un transfert, pour la déconnexion automatique. */
    @Volatile private var activite = 0L
    /** App balayée pendant un transfert : couper à la fin. */
    private var couperApresTransferts = false

    /** null : app visible. */
    private var cacheeDepuis: Long? = null
    private var verrouillage: ScheduledFuture<*>? = null

    @Volatile var serviceVoulu = false
        private set
    @Volatile var texteNotification = ""
        private set

    @Synchronized fun preparer(contexte: Context) {
        if (this::contexte.isInitialized) return
        this.contexte = contexte.applicationContext
        coffre = Coffre(this.contexte)
        reseau = Reseau(this.contexte)
        fichiers = Fichiers(this.contexte, ::emettre) { fil.execute { apresTransfert() } }
        bassin.execute { fichiers.nettoyer() }
        surveillerEcrans()
    }

    private fun <T> surFil(action: () -> T): T = try {
        fil.submit(action).get()
    } catch (e: ExecutionException) {
        throw e.cause ?: e
    }

    private fun emettre(nom: String, o: JSONObject) { auditeur?.invoke(nom, o) }

    // État

    fun etat(): JSONObject = surFil { lireEtat() }

    private fun lireEtat() = JSONObject()
        .put("laptop", coffre.laptop ?: JSONObject.NULL)
        .put("lien", lien)
        .put("erreur", erreur?.name ?: JSONObject.NULL)
        .put("delai", coffre.delai)
        .put(
            "verrou",
            JSONObject().put("codeCree", coffre.codeCree).put("ouvert", ouvert)
                .put("empreinteActive", coffre.empreinteActive).put("empreintePossible", coffre.empreintePossible),
        )
        .put("version", contexte.packageManager.getPackageInfo(contexte.packageName, 0).versionName)

    private fun annoncerEtat() = emettre("etat", lireEtat())

    private fun changerLien(nouveau: String, code: CodeErreur? = null) {
        lien = nouveau
        erreur = code
        texteNotification = when (nouveau) {
            "connecte" -> "Connecté"
            "reconnexion" -> "Reconnexion…"
            else -> "Connexion…"
        }
        if (serviceVoulu) ServiceConnexion.actualiser(contexte, texteNotification)
        annoncerEtat()
    }

    // Verrouillage

    fun creerCode(code: String, empreinte: Boolean) {
        exigerOuvert(saufSansCode = true)
        coffre.creerCode(code, empreinte)
        ouvrir()
    }

    fun ouvrirAvecCode(code: String) {
        coffre.ouvrirAvecCode(code)
        ouvrir()
    }

    fun chiffreEmpreinte(): Cipher = coffre.chiffreEmpreinte()

    fun ouvrirAvecEmpreinte(debloque: Cipher) {
        coffre.ouvrirAvecEmpreinte(debloque)
        ouvrir()
    }

    private fun ouvrir() = surFil { ouvert = true; annoncerEtat() }

    fun exigerOuvert(saufSansCode: Boolean = false) = surFil {
        verifierVerrou()
        if (!ouvert && !(saufSansCode && !coffre.codeCree)) throw Erreur(CodeErreur.verrouille)
    }

    fun toutEffacer() = surFil {
        couper()
        identite = null
        coffre.toutEffacer()
        fichiers.toutOublier()
        ouvert = false
        erreur = null
        annoncerEtat()
    }

    /** Le scanner de QR code est un autre écran de l'app : passer de l'un à l'autre ne la cache pas. */
    private fun surveillerEcrans() {
        var ecrans = 0
        (contexte as Application).registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
            override fun onActivityStarted(a: Activity) { if (ecrans++ == 0) visible(true) }
            override fun onActivityStopped(a: Activity) { if (--ecrans == 0) visible(false) }
            override fun onActivityCreated(a: Activity, etat: Bundle?) {}
            override fun onActivityResumed(a: Activity) {}
            override fun onActivityPaused(a: Activity) {}
            override fun onActivitySaveInstanceState(a: Activity, etat: Bundle) {}
            override fun onActivityDestroyed(a: Activity) {}
        })
    }

    private fun visible(oui: Boolean) = fil.execute {
        verrouillage?.cancel(false)
        if (oui) {
            couperApresTransferts = false
            verifierVerrou()
            cacheeDepuis = null
        } else {
            cacheeDepuis = SystemClock.elapsedRealtime()
            verrouillage = fil.schedule({ verifierVerrou() }, VERROU_MS, TimeUnit.MILLISECONDS)
        }
    }

    /** Android peut geler l'app et son minuteur : l'heure est aussi relue au retour. */
    private fun verifierVerrou() {
        val depuis = cacheeDepuis ?: return
        if (!ouvert || SystemClock.elapsedRealtime() - depuis < VERROU_MS) return
        ouvert = false
        activite = SystemClock.elapsedRealtime()
        terminaux?.detacherTout()
        annoncerEtat()
        rangerCles()
        surveillerInactivite()
    }

    /** Verrouillée depuis 30 minutes, sans transfert ni activité de terminal : les clés ne restent pas en mémoire. */
    private fun surveillerInactivite() {
        if (ouvert || connexion == null) return
        if (fichiers.enCours) activite = SystemClock.elapsedRealtime()
        val reste = activite + INACTIVITE_MS - SystemClock.elapsedRealtime()
        if (reste <= 0) return couper()
        fil.schedule({ surveillerInactivite() }, minOf(reste, 60_000), TimeUnit.MILLISECONDS)
    }

    /** App verrouillée et plus aucune connexion : les clés quittent la mémoire (AD-7). */
    private fun rangerCles() {
        if (ouvert || connexion != null || appairage != null) return
        identite = null
        coffre.fermer()
    }

    // Appairage

    fun appairer(texte: String) {
        exigerOuvert()
        val qr = QrCode.lire(texte)
        surFil {
            couper()
            val ancien = coffre.secrets()
            fun finir(secrets: Secrets?, code: CodeErreur?) {
                appairage = null
                if (code != null) {
                    if (ancien != null) coffre.enregistrer(ancien) else coffre.oublierAppairage()
                    emettre("appairage", JSONObject().put("etape", "erreur").put("erreur", code.name))
                } else {
                    identite = null
                    emettre("appairage", JSONObject().put("etape", "ajoute").put("laptop", secrets!!.laptop))
                }
                if (connexion == null) service(false)
                annoncerEtat()
                rangerCles()
            }
            service(true)
            emettre("appairage", JSONObject().put("etape", "recherche"))
            val moi = identite?.takeIf { it.secretQr.contentEquals(qr.secret) } ?: Appairage.Identite(contexte, qr.secret)
            identite = moi
            appairage = Appairage(contexte, fil, reseau, qr, moi, object : Appairage.Suite {
                override fun code(code: String) = emettre("appairage", JSONObject().put("etape", "code").put("code", code))
                override fun enregistrer(secrets: Secrets) = coffre.enregistrer(secrets)
                override fun ajoute(secrets: Secrets) = finir(secrets, null)
                override fun aVerifier(secrets: Secrets) = relier(secrets) { ok -> finir(secrets, if (ok) null else CodeErreur.laptop_injoignable) }
                override fun erreur(code: CodeErreur) = finir(null, code)
            })
            // Après l'affectation : sans réseau, l'échec arrive avant la fin de cet appel.
            appairage?.demarrer()
        }
    }

    fun annulerAppairage() = surFil {
        if (appairage != null) couper()
    }

    // Connexion

    fun connecter() {
        exigerOuvert()
        surFil {
            if (connexion != null || appairage != null) return@surFil
            val secrets = coffre.secrets() ?: throw Erreur(CodeErreur.non_connecte)
            relier(secrets)
        }
    }

    /** `premiere` : appelée une fois, connecté ou non. */
    private fun relier(secrets: Secrets, premiere: ((Boolean) -> Unit)? = null) {
        var attendue = premiere
        service(true)
        val telephone = secrets.telephone
        val neuve = Connexion(contexte, fil, bassin, reseau, secrets, coffre.delai, object : Connexion.Suite {
            override fun etat(etat: String) {
                if (etat == "connecte" && terminaux == null) ouvrirOutils(connexion!!, telephone)
                changerLien(etat)
                if (etat == "connecte") attendue?.let { attendue = null; it(true) }
            }
            override fun fini(code: CodeErreur?) {
                connexion = null
                terminaux = null
                suivi = null
                secrets.effacer()
                service(false)
                if (code == CodeErreur.acces_retire) coffre.oublierAppairage()
                changerLien("deconnecte", code)
                attendue?.let { attendue = null; it(false) }
                rangerCles()
            }
        })
        connexion = neuve
        neuve.demarrer()
    }

    private fun ouvrirOutils(connexion: Connexion, telephone: String) {
        terminaux = Terminaux(connexion, bassin, ::emettre) { activite = SystemClock.elapsedRealtime() }.also { it.demarrer() }
        lateinit var neuf: Suivi
        neuf = Suivi(connexion, telephone, bassin) { fichiers.surSuivi(connexion, neuf, it) }
        suivi = neuf
        neuf.demarrer()
    }

    fun deconnecter() = fil.execute { couper() }

    private fun couper() {
        connexion?.arreter()
        appairage?.let {
            it.arreter()
            appairage = null
            service(false)
            rangerCles()
        }
    }

    fun reglerDelai(secondes: Int) {
        exigerOuvert()
        surFil {
            coffre.delai = secondes.coerceIn(60, 3600)
            connexion?.reglerDelai(coffre.delai)
            annoncerEtat()
        }
    }

    /** App balayée hors des apps récentes. */
    fun tacheRetiree() = fil.execute { if (fichiers.enCours) couperApresTransferts = true else couper() }

    private fun apresTransfert() {
        activite = SystemClock.elapsedRealtime()
        if (couperApresTransferts && !fichiers.enCours) couper()
    }

    // Terminaux et fichiers

    private class Outils(val connexion: Connexion, val ssh: Ssh, val terminaux: Terminaux, val suivi: Suivi)

    /** Refusé si l'app est verrouillée ou si rien n'est connecté. */
    private fun outils(verrouIgnore: Boolean = false): Outils {
        if (!verrouIgnore) exigerOuvert()
        val c = surFil { connexion.takeIf { lien == "connecte" } } ?: throw Erreur(CodeErreur.non_connecte)
        val ssh = c.attendreSsh() ?: throw Erreur(CodeErreur.non_connecte)
        return surFil { Outils(c, ssh, terminaux ?: throw Erreur(CodeErreur.non_connecte), suivi!!) }
    }

    /** Une coupure définitive pendant l'action devient « non connecté ». */
    private fun <T> avecOutils(verrouIgnore: Boolean = false, action: (Outils) -> T): T {
        val o = outils(verrouIgnore)
        try {
            return action(o)
        } catch (e: Erreur) {
            throw e
        } catch (e: Exception) {
            throw if (o.ssh.vivante) e else Erreur(CodeErreur.non_connecte)
        }
    }

    fun terminaux() = avecOutils { it.terminaux.lister() }
    fun creerTerminal() = avecOutils { it.terminaux.creer(it.ssh) }
    fun fermerTerminal(id: String, forcer: Boolean) = avecOutils { it.terminaux.fermer(it.ssh, id, forcer) }
    fun historique(id: String) = avecOutils { it.terminaux.historique(it.ssh, id) }
    fun ouvrirTerminal(id: String, colonnes: Int, lignes: Int) = avecOutils { it.terminaux.ouvrir(id, colonnes, lignes) }

    /** Une coupure en cours n'empêche pas d'écrire : le lien garde les octets. */
    private fun terminauxOuverts(): Terminaux {
        exigerOuvert()
        return surFil { terminaux } ?: throw Erreur(CodeErreur.non_connecte)
    }

    /** L'app a pu se verrouiller pendant l'ouverture. */
    fun demarrerCanal(canal: String) = surFil { if (ouvert) terminaux?.demarrerCanal(canal) else terminaux?.detacher(canal) }
    fun ecrire(canal: String, octets: ByteArray) = terminauxOuverts().ecrire(canal, octets)
    fun redimensionner(canal: String, colonnes: Int, lignes: Int) = terminauxOuverts().redimensionner(canal, colonnes, lignes)
    fun detacher(canal: String) = surFil { terminaux }?.detacher(canal)

    fun lister(chemin: String?) = avecOutils { fichiers.lister(it.ssh, chemin) }
    fun telecharger(chemin: String) = avecOutils { fichiers.telecharger(it.connexion, it.ssh, it.suivi, chemin) }
    fun exigerConnecte() { outils() }

    /** Demandé app ouverte. L'app a pu se verrouiller pendant le choix du fichier : l'envoi part quand même. */
    fun envoyer(dossier: String, uri: Uri) = avecOutils(verrouIgnore = true) { fichiers.envoyer(it.connexion, it.ssh, it.suivi, dossier, uri) }

    fun transferts(): JSONObject {
        exigerOuvert()
        return fichiers.liste()
    }

    fun annulerTransfert(id: String) {
        exigerOuvert()
        fichiers.annuler(id)
    }

    private fun service(voulu: Boolean) {
        if (voulu == serviceVoulu) return
        serviceVoulu = voulu
        if (voulu) {
            texteNotification = "Connexion…"
            ServiceConnexion.demarrer(contexte)
        } else {
            ServiceConnexion.arreter(contexte)
        }
    }

    private const val VERROU_MS = 60_000L
    private const val INACTIVITE_MS = 30 * 60_000L
}
