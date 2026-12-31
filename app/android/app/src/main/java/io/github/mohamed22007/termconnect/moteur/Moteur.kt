package io.github.mohamed22007.termconnect.moteur

import android.annotation.SuppressLint
import android.content.Context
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
        coffre.toutEffacer()
        ouvert = false
        erreur = null
        annoncerEtat()
    }

    fun visible(oui: Boolean) = fil.execute {
        verrouillage?.cancel(false)
        if (oui) {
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
        annoncerEtat()
        rangerCles()
    }

    /** App verrouillée et plus aucune connexion : les clés quittent la mémoire (AD-7). */
    private fun rangerCles() {
        if (!ouvert && connexion == null && appairage == null) coffre.fermer()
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
                    emettre("appairage", JSONObject().put("etape", "ajoute").put("laptop", secrets!!.laptop))
                }
                if (connexion == null) service(false)
                annoncerEtat()
                rangerCles()
            }
            service(true)
            emettre("appairage", JSONObject().put("etape", "recherche"))
            appairage = Appairage(contexte, fil, reseau, qr, object : Appairage.Suite {
                override fun code(code: String) = emettre("appairage", JSONObject().put("etape", "code").put("code", code))
                override fun enregistrer(secrets: Secrets) = coffre.enregistrer(secrets)
                override fun ajoute(secrets: Secrets) = finir(secrets, null)
                override fun aVerifier(secrets: Secrets) = relier(secrets) { ok -> finir(secrets, if (ok) null else CodeErreur.laptop_injoignable) }
                override fun erreur(code: CodeErreur) = finir(null, code)
            }).also { it.demarrer() }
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
        connexion = Connexion(contexte, fil, bassin, reseau, secrets, coffre.delai, object : Connexion.Suite {
            override fun etat(etat: String) {
                changerLien(etat)
                if (etat == "connecte") attendue?.let { attendue = null; it(true) }
            }
            override fun fini(code: CodeErreur?) {
                connexion = null
                secrets.effacer()
                service(false)
                if (code == CodeErreur.acces_retire) coffre.oublierAppairage()
                changerLien("deconnecte", code)
                attendue?.let { attendue = null; it(false) }
                rangerCles()
            }
        }).also { it.demarrer() }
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

    fun tacheRetiree() = deconnecter()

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
}
