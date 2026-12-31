package io.github.mohamed22007.termconnect

import android.Manifest
import android.content.Intent
import android.hardware.biometrics.BiometricPrompt
import android.os.CancellationSignal
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import io.github.mohamed22007.termconnect.moteur.CodeErreur
import io.github.mohamed22007.termconnect.moteur.Erreur
import io.github.mohamed22007.termconnect.moteur.Moteur
import java.util.Base64
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import org.json.JSONObject

/** Pont entre les écrans et le moteur. Contrat : app/src/moteur.ts. */
@CapacitorPlugin(
    name = "Moteur",
    permissions = [Permission(alias = "notifications", strings = [Manifest.permission.POST_NOTIFICATIONS])],
)
class MoteurPlugin : Plugin() {
    private val bassin = Executors.newCachedThreadPool()

    override fun load() {
        Moteur.preparer(context)
        Moteur.auditeur = { nom, o -> notifyListeners(nom, JSObject(o.toString())) }
    }

    private fun repondre(call: PluginCall, sur: Executor = bassin, action: () -> JSONObject?) = sur.execute {
        try {
            val r = action()
            if (r == null) call.resolve() else call.resolve(JSObject(r.toString()))
        } catch (e: Exception) {
            refuser(call, e)
        }
    }

    private fun refuser(call: PluginCall, e: Exception) {
        val erreur = e as? Erreur ?: Erreur(CodeErreur.interne)
        call.reject(erreur.code.name, erreur.code.name, erreur.donnees?.let { JSObject(it.toString()) })
    }

    private fun PluginCall.texte(nom: String) = getString(nom) ?: throw Erreur(CodeErreur.interne)
    private fun PluginCall.entier(nom: String) = getInt(nom) ?: throw Erreur(CodeErreur.interne)

    private fun rien(action: () -> Unit): JSONObject? { action(); return null }

    @PluginMethod fun etat(call: PluginCall) = repondre(call) { Moteur.etat() }

    @PluginMethod fun creerCode(call: PluginCall) =
        repondre(call) { rien { Moteur.creerCode(call.texte("code"), call.getBoolean("empreinte") == true) } }

    @PluginMethod fun ouvrirAvecCode(call: PluginCall) = repondre(call) { rien { Moteur.ouvrirAvecCode(call.texte("code")) } }

    @PluginMethod fun ouvrirAvecEmpreinte(call: PluginCall) = bassin.execute {
        try {
            val chiffre = Moteur.chiffreEmpreinte()
            activity.runOnUiThread { demanderEmpreinte(call, BiometricPrompt.CryptoObject(chiffre)) }
        } catch (e: Exception) {
            refuser(call, e)
        }
    }

    private fun demanderEmpreinte(call: PluginCall, objet: BiometricPrompt.CryptoObject) {
        BiometricPrompt.Builder(context)
            .setTitle("Ouvrir Term Connect")
            .setNegativeButton("Utiliser le code", context.mainExecutor) { _, _ -> refuser(call, Erreur(CodeErreur.annule)) }
            .build()
            .authenticate(objet, CancellationSignal(), context.mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(r: BiometricPrompt.AuthenticationResult) =
                    repondre(call) { rien { Moteur.ouvrirAvecEmpreinte(r.cryptoObject.cipher!!) } }

                override fun onAuthenticationError(code: Int, texte: CharSequence?) = refuser(
                    call,
                    Erreur(
                        when (code) {
                            BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED, BiometricPrompt.BIOMETRIC_ERROR_CANCELED,
                            BiometricPrompt.BIOMETRIC_ERROR_TIMEOUT,
                            -> CodeErreur.annule
                            else -> CodeErreur.empreinte_indisponible
                        },
                    ),
                )
            })
    }

    @PluginMethod fun toutEffacer(call: PluginCall) = repondre(call) { rien { Moteur.toutEffacer() } }

    @PluginMethod fun appairer(call: PluginCall) = avecNotifications(call)
    @PluginMethod fun connecter(call: PluginCall) = avecNotifications(call)

    /** Demandée une seule fois. Refusée, le service marche quand même. */
    private fun avecNotifications(call: PluginCall) {
        if (getPermissionState("notifications") == PermissionState.PROMPT) {
            requestPermissionForAlias("notifications", call, "apresNotifications")
        } else {
            apresNotifications(call)
        }
    }

    @PermissionCallback private fun apresNotifications(call: PluginCall) = repondre(call) {
        rien { if (call.methodName == "appairer") Moteur.appairer(call.texte("texte")) else Moteur.connecter() }
    }

    @PluginMethod fun annulerAppairage(call: PluginCall) = repondre(call) { rien { Moteur.annulerAppairage() } }
    @PluginMethod fun deconnecter(call: PluginCall) = repondre(call) { rien { Moteur.deconnecter() } }

    /** Un seul fil : l'ordre des touches est gardé. */
    private val ecritures = Executors.newSingleThreadExecutor()

    @PluginMethod fun terminaux(call: PluginCall) = repondre(call) { Moteur.terminaux() }
    @PluginMethod fun creerTerminal(call: PluginCall) = repondre(call) { Moteur.creerTerminal() }
    @PluginMethod fun fermerTerminal(call: PluginCall) =
        repondre(call) { rien { Moteur.fermerTerminal(call.texte("id"), call.getBoolean("forcer") == true) } }

    @PluginMethod fun historique(call: PluginCall) = repondre(call) { Moteur.historique(call.texte("id")) }

    @PluginMethod fun ouvrirTerminal(call: PluginCall) = bassin.execute {
        try {
            val canal = Moteur.ouvrirTerminal(call.texte("id"), call.entier("colonnes"), call.entier("lignes"))
            // L'écran connaît le canal avant la première sortie.
            call.resolve(JSObject().put("canal", canal))
            Moteur.demarrerCanal(canal)
        } catch (e: Exception) {
            refuser(call, e)
        }
    }

    @PluginMethod fun ecrire(call: PluginCall) =
        repondre(call, ecritures) { rien { Moteur.ecrire(call.texte("canal"), Base64.getDecoder().decode(call.texte("donnees"))) } }

    @PluginMethod fun redimensionner(call: PluginCall) =
        repondre(call, ecritures) { rien { Moteur.redimensionner(call.texte("canal"), call.entier("colonnes"), call.entier("lignes")) } }

    @PluginMethod fun detacher(call: PluginCall) = repondre(call) { rien { Moteur.detacher(call.texte("canal")) } }

    @PluginMethod fun lister(call: PluginCall) = repondre(call) { Moteur.lister(call.getString("chemin")) }
    @PluginMethod fun telecharger(call: PluginCall) = repondre(call) { JSONObject().put("id", Moteur.telecharger(call.texte("chemin"))) }
    @PluginMethod fun transferts(call: PluginCall) = repondre(call) { Moteur.transferts() }
    @PluginMethod fun annulerTransfert(call: PluginCall) = repondre(call) { rien { Moteur.annulerTransfert(call.texte("id")) } }

    @PluginMethod fun envoyer(call: PluginCall) = bassin.execute {
        try {
            Moteur.exigerConnecte()
            val choix = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
            activity.runOnUiThread { startActivityForResult(call, choix, "fichierChoisi") }
        } catch (e: Exception) {
            refuser(call, e)
        }
    }

    @ActivityCallback private fun fichierChoisi(call: PluginCall?, r: ActivityResult) {
        val uri = r.data?.data
        repondre(call ?: return) {
            JSONObject().put("id", if (uri == null) JSONObject.NULL else Moteur.envoyer(call.texte("dossier"), uri))
        }
    }

    @PluginMethod fun reglerDelai(call: PluginCall) = repondre(call) { rien { Moteur.reglerDelai(call.entier("secondes")) } }
}
