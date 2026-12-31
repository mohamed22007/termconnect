package io.github.mohamed22007.termconnect.moteur

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import android.os.PowerManager
import io.github.mohamed22007.termconnect.MainActivity
import io.github.mohamed22007.termconnect.R

/** Garde l'app en vie pendant une connexion, une reconnexion ou un appairage (AD-4). */
class ServiceConnexion : Service() {
    private lateinit var reveil: PowerManager.WakeLock

    override fun onCreate() {
        Moteur.preparer(this)
        reveil = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "termconnect:lien")
        reveil.acquire()
    }

    override fun onStartCommand(demande: Intent?, options: Int, numero: Int): Int {
        if (demande?.action == DECONNECTER) Moteur.deconnecter()
        startForeground(NUMERO, notification(this, Moteur.texteNotification), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
        // Arrêté pendant son démarrage : Android exige quand même startForeground avant.
        if (!Moteur.serviceVoulu) stopSelf()
        return START_NOT_STICKY
    }

    /** L'app est balayée hors des apps récentes. */
    override fun onTaskRemoved(tache: Intent?) = Moteur.tacheRetiree()

    override fun onDestroy() = reveil.release()

    override fun onBind(demande: Intent?): IBinder? = null

    companion object {
        private const val NUMERO = 1
        private const val CANAL = "connexion"
        private const val DECONNECTER = "deconnecter"

        /** Android l'autorise seulement quand l'app est visible. */
        fun demarrer(contexte: Context) {
            contexte.startForegroundService(Intent(contexte, ServiceConnexion::class.java))
        }

        fun arreter(contexte: Context) {
            contexte.stopService(Intent(contexte, ServiceConnexion::class.java))
        }

        fun actualiser(contexte: Context, texte: String) =
            contexte.getSystemService(NotificationManager::class.java).notify(NUMERO, notification(contexte, texte))

        private fun notification(contexte: Context, texte: String): Notification {
            contexte.getSystemService(NotificationManager::class.java)
                .createNotificationChannel(NotificationChannel(CANAL, "Connexion", NotificationManager.IMPORTANCE_LOW))
            val ouvrir = PendingIntent.getActivity(contexte, 0, Intent(contexte, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
            val couper = PendingIntent.getService(
                contexte, 0, Intent(contexte, ServiceConnexion::class.java).setAction(DECONNECTER), PendingIntent.FLAG_IMMUTABLE,
            )
            return Notification.Builder(contexte, CANAL)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(texte)
                .setContentIntent(ouvrir)
                .setOngoing(true)
                .setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
                .addAction(Notification.Action.Builder(null, "Déconnecter", couper).build())
                .build()
        }
    }
}
