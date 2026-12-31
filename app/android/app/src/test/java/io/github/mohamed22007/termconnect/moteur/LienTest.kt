package io.github.mohamed22007.termconnect.moteur

import java.io.IOException
import java.util.Random
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlin.concurrent.thread
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LienTest {
    private val minuteur = Executors.newScheduledThreadPool(1)
    private val reseau = Executors.newCachedThreadPool()
    private val temps = AtomicLong()

    @After fun arreter() {
        minuteur.shutdownNow()
        reseau.shutdownNow()
    }

    /** Deux files de messages. Après `coupeApres` messages, tout ce qui reste est perdu, dans les deux sens. */
    private inner class Cable(private val coupeApres: Int = Int.MAX_VALUE) {
        private val compte = AtomicInteger()
        @Volatile var coupe = false
        lateinit var versLaptop: (ByteArray) -> Unit
        lateinit var versApp: (ByteArray) -> Unit
        lateinit var mort: () -> Unit
        private val aller = LinkedBlockingQueue<ByteArray>()
        private val retour = LinkedBlockingQueue<ByteArray>()
        val app = object : Tunnel {
            override fun envoyer(octets: ByteArray): Boolean { assertTrue(octets.size <= Trame.TAILLE_MAX); aller.add(octets); return true }
            override fun fermer() { coupe = true }
        }
        fun envoyerAApp(o: ByteArray) { retour.add(o) }
        fun brancher() {
            reseau.execute { porter(aller) { versLaptop(it) }; mort() }
            reseau.execute { porter(retour) { versApp(it) } }
        }
        private fun porter(file: LinkedBlockingQueue<ByteArray>, livrer: (ByteArray) -> Unit) {
            while (!coupe) {
                val m = try { file.poll(20, TimeUnit.MILLISECONDS) } catch (_: InterruptedException) { return } ?: continue
                if (compte.incrementAndGet() > coupeApres) coupe = true else livrer(m)
            }
        }
    }

    /** Côté laptop, écrit à part, le plus simplement possible. Il envoie `aEnvoyer` et range ce qu'il reçoit. */
    private class FauxLaptop(val aEnvoyer: ByteArray) {
        val recus = java.io.ByteArrayOutputStream()
        val bonjours = mutableListOf<JSONObject>()
        var confirme = 0
        var envoye = 0
        private var cable: Cable? = null
        val reglages = mutableListOf<Int>()

        @Synchronized fun recevoir(c: Cable, t: ByteArray) {
            if (t[0].toInt() == Trame.BONJOUR) {
                val b = Trame.lireJson(t)
                bonjours.add(b)
                cable = c
                confirme = b.getInt("recu")
                envoye = confirme
                c.envoyerAApp(Trame.json(Trame.BONJOUR, JSONObject().put("version", 1).put("recu", recus.size())))
                pousser()
                return
            }
            if (c !== cable) return
            when (t[0].toInt()) {
                Trame.DONNEES -> {
                    val p = Trame.lirePosition(t)
                    assertTrue("trou", p <= recus.size())
                    val saut = (recus.size() - p).toInt()
                    if (saut < t.size - 9) recus.write(t, 9 + saut, t.size - 9 - saut)
                    c.envoyerAApp(Trame.recu(recus.size().toLong()))
                }
                Trame.RECU -> {
                    val p = Trame.lirePosition(t).toInt()
                    assertTrue(p in confirme..envoye)
                    confirme = p
                    pousser()
                }
                Trame.PING -> c.envoyerAApp(Trame.simple(Trame.PONG))
                Trame.REGLAGE -> reglages.add(Trame.lireJson(t).getInt("delai"))
            }
        }

        private fun pousser() {
            while (envoye < aEnvoyer.size && envoye - confirme < 4 * 1024 * 1024) {
                val fin = minOf(aEnvoyer.size, envoye + Trame.DONNEES_MAX)
                cable!!.envoyerAApp(Trame.donnees(envoye.toLong(), aEnvoyer.copyOfRange(envoye, fin)))
                envoye = fin
            }
        }
    }

    private class Temoin : Lien.Suite {
        val ouvertures = LinkedBlockingQueue<Unit>()
        val coupures = LinkedBlockingQueue<Unit>()
        val fins = LinkedBlockingQueue<String>()
        override fun ouvert() { ouvertures.add(Unit) }
        override fun coupe() { coupures.add(Unit) }
        override fun fini(raison: String) { fins.add(raison) }
        fun attendreOuvert() = assertTrue(ouvertures.poll(5, TimeUnit.SECONDS) != null)
    }

    private fun lien(temoin: Lien.Suite) = Lien("tel", 300, minuteur, { temps.get() }, temoin)

    private fun relier(lien: Lien, laptop: FauxLaptop, coupeApres: Int = Int.MAX_VALUE) = Cable(coupeApres).also { c ->
        c.versLaptop = { laptop.recevoir(c, it) }
        c.versApp = { lien.recevoir(c.app, it) }
        c.mort = { lien.perdu(c.app) }
        c.brancher()
        lien.essayer(c.app)
    }

    private fun octets(n: Int, graine: Long) = ByteArray(n).also { Random(graine).nextBytes(it) }

    @Test(timeout = 60_000) fun `tunnels coupes au hasard, dans les deux sens`() {
        val hasard = Random(7)
        val versLaptop = octets(30_000_000, 1)
        val versApp = octets(30_000_000, 2)
        val laptop = FauxLaptop(versApp)
        val coupures = AtomicInteger()
        lateinit var lien: Lien
        val suite = object : Lien.Suite {
            override fun ouvert() {}
            override fun coupe() {
                // Parfois 0 ou 1 message : la réponse BONJOUR est alors perdue.
                val n = coupures.incrementAndGet()
                reseau.execute { relier(lien, laptop, if (n < 60) hasard.nextInt(if (n % 5 == 0) 3 else 200) else Int.MAX_VALUE) }
            }
            override fun fini(raison: String) = throw AssertionError(raison)
        }
        lien = lien(suite)
        relier(lien, laptop, 30)
        val ecriture = thread {
            var i = 0
            while (i < versLaptop.size) { val n = minOf(1 + hasard.nextInt(50_000), versLaptop.size - i); lien.sortie.write(versLaptop, i, n); i += n }
        }
        assertArrayEquals(versApp, lien.entree.readNBytes(versApp.size))
        ecriture.join()
        while (synchronized(laptop) { laptop.recus.size() } < versLaptop.size) Thread.sleep(10)
        assertArrayEquals(versLaptop, laptop.recus.toByteArray())
        assertTrue("coupures : $coupures", coupures.get() >= 50)
        assertEquals(1, laptop.bonjours.map { it.getString("lien") }.toSet().size)
        assertEquals(laptop.bonjours.map { it.getInt("tunnel") }.sorted().distinct(), laptop.bonjours.map { it.getInt("tunnel") })
        assertEquals("reprise", laptop.bonjours.last().getString("mode"))
    }

    @Test(timeout = 20_000) fun `passage sans trou vers un deuxieme tunnel`() {
        val temoin = Temoin()
        val lien = lien(temoin)
        val laptop = FauxLaptop(octets(100_000, 3))
        val premier = relier(lien, laptop)
        temoin.attendreOuvert()
        lien.entree.readNBytes(50_000)
        // Le deuxième ne répond pas : le premier continue.
        val muet = Cable().also { c -> c.versLaptop = {}; c.versApp = {}; c.mort = {}; c.brancher(); lien.essayer(c.app) }
        lien.sortie.write(ByteArray(10))
        assertFalse(premier.coupe)
        val second = relier(lien, laptop)
        temoin.attendreOuvert()
        assertTrue(premier.coupe)
        assertTrue(muet.coupe)
        assertFalse(second.coupe)
        assertArrayEquals(laptop.aEnvoyer.copyOfRange(50_000, 100_000), lien.entree.readNBytes(50_000))
        assertTrue(temoin.coupures.isEmpty())
        // Une trame en retard de l'ancien tunnel est ignorée.
        lien.recevoir(premier.app, Trame.donnees(100_000, ByteArray(5)))
        assertEquals(0, lien.entree.available())
    }

    @Test(timeout = 20_000) fun `doublon ignore et trou refuse`() {
        val temoin = Temoin()
        val lien = lien(temoin)
        val c = relier(lien, FauxLaptop(ByteArray(0)))
        temoin.attendreOuvert()
        lien.recevoir(c.app, Trame.donnees(0, byteArrayOf(1, 2, 3)))
        lien.recevoir(c.app, Trame.donnees(1, byteArrayOf(2, 3, 4)))
        lien.recevoir(c.app, Trame.donnees(0, byteArrayOf(1)))
        assertArrayEquals(byteArrayOf(1, 2, 3, 4), lien.entree.readNBytes(4))
        lien.recevoir(c.app, Trame.donnees(9, byteArrayOf(1)))
        assertTrue(c.coupe)
        assertEquals(1, temoin.coupures.size)
    }

    @Test(timeout = 20_000) fun `l'ecriture s'arrete quand rien n'est confirme, puis reprend`() {
        val temoin = Temoin()
        val lien = lien(temoin)
        val laptop = FauxLaptop(ByteArray(0))
        relier(lien, laptop)
        temoin.attendreOuvert()
        val muet = Cable()
        muet.versApp = { lien.recevoir(muet.app, it) }
        muet.versLaptop = { if (it[0].toInt() == Trame.BONJOUR) muet.envoyerAApp(Trame.json(Trame.BONJOUR, JSONObject().put("version", 1).put("recu", 0))) }
        muet.mort = { lien.perdu(muet.app) }
        muet.brancher()
        lien.essayer(muet.app)
        temoin.attendreOuvert()
        val fini = CountDownLatch(1)
        val donnees = octets(3_000_000, 4)
        thread { lien.sortie.write(donnees); fini.countDown() }
        assertFalse(fini.await(500, TimeUnit.MILLISECONDS))
        relier(lien, laptop)
        assertTrue(fini.await(5, TimeUnit.SECONDS))
        while (synchronized(laptop) { laptop.recus.size() } < donnees.size) Thread.sleep(10)
        assertArrayEquals(donnees, laptop.recus.toByteArray())
    }

    /** Tunnel piloté à la main. `reaction` : appelée pendant l'envoi, comme une réponse très rapide. */
    private class Direct(val reaction: (ByteArray) -> Unit = {}) : Tunnel {
        val trames = mutableListOf<ByteArray>()
        override fun envoyer(octets: ByteArray): Boolean { trames.add(octets); reaction(octets); return true }
        override fun fermer() {}
        fun donnees() = trames.filter { it[0].toInt() == Trame.DONNEES }
    }

    private fun bonjour(recu: Int) = Trame.json(Trame.BONJOUR, JSONObject().put("version", 1).put("recu", recu))

    @Test(timeout = 20_000) fun `un RECU qui depasse le renvoi en cours ne fausse pas les positions`() {
        val temoin = Temoin()
        val lien = lien(temoin)
        val ancien = Direct()
        lien.essayer(ancien)
        lien.recevoir(ancien, bonjour(0))
        val tout = octets(400, 6)
        for (i in 0 until 4) lien.sortie.write(tout, i * 100, 100)
        lateinit var nouveau: Direct
        // Le laptop avait déjà 350 octets par l'ancien tunnel : il le dit dès la première trame renvoyée.
        nouveau = Direct { if (it[0].toInt() == Trame.DONNEES) lien.recevoir(nouveau, Trame.recu(350)) }
        lien.essayer(nouveau)
        lien.recevoir(nouveau, bonjour(50))
        lien.sortie.write(byteArrayOf(7, 8))
        val attendu = tout + byteArrayOf(7, 8)
        for (t in nouveau.donnees()) {
            val p = Trame.lirePosition(t).toInt()
            assertArrayEquals(attendu.copyOfRange(p, p + t.size - 9), t.copyOfRange(9, t.size))
        }
        assertEquals(400, Trame.lirePosition(nouveau.donnees().last()))
        assertTrue(temoin.fins.isEmpty() && temoin.coupures.isEmpty())
    }

    @Test(timeout = 20_000) fun `un tunnel remplace ne livre plus rien`() {
        val temoin = Temoin()
        val lien = lien(temoin)
        val ancien = Direct()
        val nouveau = Direct()
        lien.essayer(ancien)
        lien.recevoir(ancien, bonjour(0))
        lien.essayer(nouveau)
        lien.recevoir(nouveau, bonjour(0))
        lien.sortie.write(ByteArray(10))
        lien.recevoir(ancien, Trame.donnees(0, byteArrayOf(1, 2, 3)))
        lien.recevoir(ancien, Trame.recu(10))
        lien.recevoir(ancien, Trame.json(Trame.FIN, JSONObject().put("raison", "stop")))
        lien.perdu(ancien)
        assertEquals(0, lien.entree.available())
        assertTrue(lien.connecte && temoin.fins.isEmpty() && temoin.coupures.isEmpty())
        // Le RECU ignoré n'a rien effacé : les octets repartent sur le tunnel suivant.
        val dernier = Direct()
        lien.essayer(dernier)
        lien.recevoir(dernier, bonjour(0))
        assertEquals(1, dernier.donnees().size)
    }

    @Test(timeout = 20_000) fun `un tunnel plus ancien ne reprend pas la place du plus recent`() {
        val temoin = Temoin()
        val lien = lien(temoin)
        val lent = Direct()
        val rapide = Direct()
        lien.essayer(lent)
        lien.essayer(rapide)
        lien.recevoir(rapide, bonjour(0))
        lien.recevoir(lent, bonjour(0))
        assertEquals(1, temoin.ouvertures.size)
        lien.sortie.write(ByteArray(10))
        assertEquals(1, rapide.donnees().size)
        assertEquals(0, lent.donnees().size)
        assertEquals(listOf(1, 2), listOf(lent, rapide).map { Trame.lireJson(it.trames[0]).getInt("tunnel") })
    }

    @Test(timeout = 20_000) fun `le BONJOUR du laptop peut etre en retard sur un RECU de l'ancien tunnel`() {
        val temoin = Temoin()
        val lien = lien(temoin)
        val ancien = Direct()
        val nouveau = Direct()
        lien.essayer(ancien)
        lien.recevoir(ancien, bonjour(0))
        val donnees = octets(150, 5)
        lien.sortie.write(donnees, 0, 100)
        lien.essayer(nouveau)
        // Le laptop répond, puis reçoit encore 60 octets par l'ancien tunnel. Le RECU arrive avant la réponse.
        lien.recevoir(ancien, Trame.recu(100))
        lien.sortie.write(donnees, 100, 50)
        lien.recevoir(nouveau, bonjour(40))
        assertTrue(temoin.fins.isEmpty())
        assertEquals(listOf(Trame.BONJOUR, Trame.REGLAGE, Trame.DONNEES), nouveau.trames.map { it[0].toInt() })
        val t = nouveau.trames.last()
        assertEquals(100, Trame.lirePosition(t))
        assertArrayEquals(donnees.copyOfRange(100, 150), t.copyOfRange(9, t.size))
    }

    @Test(timeout = 20_000) fun `silence de 15 secondes puis delai ecoule`() {
        val temoin = Temoin()
        val lien = lien(temoin)
        val c = Cable()
        c.versApp = { lien.recevoir(c.app, it) }
        c.versLaptop = { if (it[0].toInt() == Trame.BONJOUR) c.envoyerAApp(Trame.json(Trame.BONJOUR, JSONObject().put("version", 1).put("recu", 0))) }
        c.mort = {}
        c.brancher()
        lien.essayer(c.app)
        temoin.attendreOuvert()
        lien.reglerDelai(60)
        temps.set(14_999); lien.battre()
        assertTrue(lien.connecte)
        temps.set(15_000); lien.battre()
        assertFalse(lien.connecte)
        assertEquals(1, temoin.coupures.size)
        temps.set(74_999); lien.battre()
        assertTrue(lien.vivant)
        temps.set(75_000); lien.battre()
        assertEquals("delai", temoin.fins.poll(1, TimeUnit.SECONDS))
        assertEquals(-1, lien.entree.read())
        try { lien.sortie.write(1); throw AssertionError() } catch (_: IOException) {}
    }

    @Test(timeout = 20_000) fun `reseau perdu, le tunnel dit s'il marche encore`() {
        var reponses = 0
        val lien = lien(object : Lien.Suite {
            override fun ouvert() {}
            override fun repond() { reponses++ }
            override fun coupe() {}
            override fun fini(raison: String) {}
        })
        val tunnel = Direct()
        lien.essayer(tunnel)
        lien.recevoir(tunnel, bonjour(0))
        // Réponse à un battement ordinaire : rien à dire.
        lien.recevoir(tunnel, Trame.simple(Trame.PONG))
        assertEquals(0, reponses)
        lien.sonder()
        assertEquals(Trame.PING, tunnel.trames.last()[0].toInt())
        assertEquals(0, reponses)
        lien.recevoir(tunnel, Trame.simple(Trame.PONG))
        lien.recevoir(tunnel, Trame.simple(Trame.PONG))
        assertEquals(1, reponses)
        assertTrue(lien.connecte)
    }

    @Test(timeout = 20_000) fun `lien inconnu, version et reglage`() {
        for ((reponse, attendu) in listOf(
            Trame.json(Trame.FIN, JSONObject().put("raison", "lien_inconnu")) to "lien_inconnu",
            Trame.json(Trame.BONJOUR, JSONObject().put("version", 2).put("recu", 0)) to "version",
            Trame.json(Trame.BONJOUR, JSONObject().put("version", 1).put("recu", 50)) to "lien_inconnu",
        )) {
            val temoin = Temoin()
            val lien = lien(temoin)
            val c = Cable().also { c -> c.versLaptop = {}; c.versApp = {}; c.mort = {} }
            lien.essayer(c.app)
            lien.recevoir(c.app, reponse)
            assertEquals(attendu, temoin.fins.poll(1, TimeUnit.SECONDS))
            assertTrue(c.coupe)
        }
        val temoin = Temoin()
        val lien = lien(temoin)
        val laptop = FauxLaptop(ByteArray(0))
        relier(lien, laptop)
        temoin.attendreOuvert()
        lien.reglerDelai(600)
        while (synchronized(laptop) { laptop.reglages.size } < 2) Thread.sleep(5)
        assertEquals(listOf(300, 600), laptop.reglages)
    }
}
