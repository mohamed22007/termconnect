import { partagerTerminaux, terminauxPartages } from '../bashrc.ts';
import { ecrireVeille, lireVeille } from '../reglages.ts';

export const SCRIPT_SSH = '/usr/lib/termconnect/reglage-ssh';

export interface Outils {
  chemin: string;
  /** Le ~/.bashrc de l'utilisateur. */
  bashrc: string;
  administrateur: boolean;
  parSsh: boolean;
  dire(texte: string): void;
  /** null : plus personne ne répond (Ctrl-C, Ctrl-D, entrée fermée). */
  demander(question: string): Promise<string | null>;
  /** Pareil, sans afficher la réponse. */
  demanderCache(question: string): Promise<string | null>;
  /** Un compte de rendez-vous privé est déjà enregistré. */
  comptePrive(): boolean;
  /** Demande et enregistre ce compte. */
  rendezvous(): Promise<number>;
  /** Lance une commande dans le terminal et donne son code de sortie. */
  lancer(commande: string, args: string[]): number;
  /** Adresses où le port SSH écoute, par exemple « 0.0.0.0:22 ». */
  ecoutesSsh(): string[];
}

const LOCALES = ['127.0.0.1:22', '[::1]:22'];
export const ouvertAuReseau = (ecoutes: string[]) => ecoutes.some((a) => !LOCALES.includes(a));

class Abandon extends Error {}

export async function setup(o: Outils): Promise<number> {
  if (o.administrateur) {
    o.dire('Lancez « termconnect setup » sans sudo. Le mot de passe sera demandé si besoin.');
    return 1;
  }
  const accord = async (question: string) => {
    for (;;) {
      const r = (await o.demander(`${question} (oui/non) : `))?.trim().toLowerCase();
      if (r === undefined) throw new Abandon();
      if (r === 'oui' || r === 'o') return true;
      if (r === 'non' || r === 'n') return false;
      o.dire('Répondez oui ou non.');
    }
  };

  try {
    const avant = lireVeille(o.chemin); // un fichier abîmé s'arrête ici, avant tout changement
    const refus: string[] = [];
    o.dire('Term Connect : préparer ce laptop.\nChaque réglage demande votre accord. Rien ne change sans un oui.');

    o.dire('\n1. SSH, seulement depuis ce laptop');
    if (o.lancer(SCRIPT_SSH, ['verifier']) === 0) {
      o.dire('Déjà fait : SSH répond seulement sur ce laptop.');
    } else {
      o.dire(
        "Term Connect utilise le serveur SSH d'Ubuntu. Il sera installé s'il manque,\n" +
          'et joignable seulement depuis ce laptop, jamais depuis le réseau.\n' +
          "Le mot de passe de votre compte Ubuntu sera demandé.",
      );
      if (ouvertAuReseau(o.ecoutesSsh())) {
        o.dire(
          '\nATTENTION : SSH est ouvert au réseau aujourd\'hui.\n' +
            "Les connexions SSH directes depuis d'autres appareils ne marcheront plus.",
        );
      }
      if (o.parSsh) {
        o.dire('Vous êtes connecté par SSH : vous ne pourrez plus revenir de cette façon.');
      }
      if (await accord('Réserver SSH à ce laptop ?')) {
        if (o.lancer('sudo', ['-v']) !== 0) {
          o.dire("\nAccès administrateur refusé : mot de passe faux, ou compte sans ce droit.\nSSH n'a pas été changé.\nRelancez « termconnect setup ».");
          return 1;
        }
        if (o.lancer('sudo', [SCRIPT_SSH, 'appliquer']) !== 0) {
          o.dire("\nLe réglage SSH a échoué. L'erreur est affichée au-dessus.\nLes autres réglages n'ont pas été changés.");
          return 1;
        }
      } else {
        refus.push('Sans SSH, le téléphone ne pourra ouvrir ni terminal ni fichier.');
      }
    }

    const actuel = (v: boolean | undefined) => (v === undefined ? '' : `\nChoix actuel : ${v ? 'oui' : 'non'}.`);

    o.dire(
      '\n2. Veille automatique\n' +
        'Pendant « termconnect start », le laptop ne se met pas en veille tout seul.\n' +
        `« termconnect stop » remet la veille normale.${actuel(avant?.automatique)}`,
    );
    const automatique = await accord('Bloquer la veille automatique pendant start ?');
    if (!automatique) refus.push('Le laptop pourra se mettre en veille et couper la connexion.');

    o.dire(
      '\n3. Écran fermé\n' +
        'Pendant « termconnect start », le laptop reste allumé écran fermé, seulement sur secteur.\n' +
        `Ne le mettez pas dans un sac fermé pendant ce temps : il peut chauffer.${actuel(avant?.ecran_ferme)}`,
    );
    const ecran_ferme = await accord("Rester allumé écran fermé, sur secteur ?");
    if (!ecran_ferme) refus.push("Fermer l'écran coupera la connexion.");

    const partage = terminauxPartages(o.bashrc);
    o.dire(
      '\n4. Terminaux partagés\n' +
        "Chaque nouveau terminal du laptop s'ouvre dans tmux, et apparaît sur le téléphone.\n" +
        'Fermer la fenêtre ferme aussi le terminal sur le téléphone. Pour le garder ouvert : Ctrl-b, puis d.\n' +
        `Une ligne est ajoutée à la fin de ~/.bashrc. Répondre non la retire.\nChoix actuel : ${partage ? 'oui' : 'non'}.`,
    );
    const partager = await accord('Partager les nouveaux terminaux ?');
    if (!partager) refus.push('Les terminaux ouverts sur le laptop ne seront pas visibles sur le téléphone.');

    partagerTerminaux(o.bashrc, partager);
    ecrireVeille(o.chemin, { automatique, ecran_ferme });
    o.dire('\nPréparation terminée.');
    if (partager && !partage) {
      o.dire(
        'Les terminaux déjà ouverts ne sont pas partagés. Fermez-les et ouvrez-en de nouveaux,\n' +
          'ou tapez « exec bash » dans chacun.',
      );
    }
    if (refus.length) o.dire(`Ce qui ne marchera pas :\n${refus.map((r) => `- ${r}`).join('\n')}`);

    o.dire(
      '\n5. Rendez-vous privé (facultatif)\n' +
        'Le téléphone et le laptop se trouvent grâce à un serveur public gratuit.\n' +
        'Un compte privé gratuit, chez EMQX par exemple, rend ce service plus fiable.',
    );
    if (o.comptePrive()) o.dire('Déjà fait. Pour le changer : termconnect rendezvous');
    else if (await accord('Avez-vous un compte à ajouter ?')) await o.rendezvous();
    else o.dire('Pour le faire plus tard : termconnect rendezvous');
    return 0;
  } catch (e) {
    if (e instanceof Abandon) {
      o.dire('\nArrêté avant la fin. Relancez « termconnect setup » pour finir.');
      return 1;
    }
    o.dire(`\n${(e as Error).message}`);
    return 1;
  }
}
