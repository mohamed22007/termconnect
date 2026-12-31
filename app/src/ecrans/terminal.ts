import { FitAddon } from '@xterm/addon-fit';
import { Terminal as Xterm } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { rejet, type Contexte, type Ecran, type Fabrique } from '../app.ts';
import { bouton, el, icone, titre } from '../dom.ts';
import { decalage, decompresser, lireLigne, type Style } from '../historique.ts';
import type { Etat, EtatLien } from '../moteur.ts';
import { depuisBase64, texteVersBase64, versBase64 } from '../octets.ts';
import { ERREURS, erreurConnexion, propre } from '../textes.ts';
import { avecCtrl, collage, fleche, type Fleche } from '../touches.ts';
import { accueil } from './accueil.ts';
import { reessayer } from './cadre.ts';
import { fermerTerminal } from './terminaux.ts';

const POLICE = '14px "JetBrains Mono"';
/** Les Ctrl les plus utiles, sans passer par le clavier. Les autres se tapent au clavier. */
const LETTRES = ['C', 'D', 'Z', 'L', 'R', 'A', 'E', 'U', 'W', 'K', 'X', 'O'];

export const terminal =
  (id: string, nom: string): Fabrique =>
  (ctx) =>
    ouvrir(ctx, id, nom);

function ouvrir(ctx: Contexte, id: string, nom: string): Ecran {
  const xterm = new Xterm({
    fontFamily: '"JetBrains Mono", monospace',
    fontSize: 14,
    lineHeight: 1.2,
    cursorBlink: true,
    // Rend le contenu lisible par TalkBack.
    screenReaderMode: true,
    theme: {
      background: '#08191d',
      foreground: '#e6f1ef',
      cursor: '#ff7a59',
      cursorAccent: '#08191d',
      selectionBackground: '#28565f',
    },
  });
  const ajuster = new FitAddon();
  xterm.loadAddon(ajuster);
  // Liens cachés derrière un texte (OSC 8) et presse-papiers (OSC 52) : ce qui s'affiche
  // sur le laptop ne doit ni ouvrir une page ni changer le téléphone.
  xterm.parser.registerOscHandler(8, () => true);
  xterm.parser.registerOscHandler(52, () => true);

  const ecran = el('div', 'xterm-boite');
  // Les anciennes lignes, juste au-dessus de l'écran en direct : Android fait défiler les deux ensemble, sans réseau.
  const passe = el('div', 'historique');
  const defile = el('div', 'defile distant', passe, ecran);
  const entete = titre(propre(nom));
  const dossier = el('bdi', 'mono fin');
  const bandeau = el('div', { classe: 'bandeau', attributs: { role: 'status' } });
  const lettres = el('div', { classe: 'lettres', attributs: { role: 'group', 'aria-label': 'Ctrl et une lettre' } });
  lettres.hidden = true;

  let canal: string | null = null;
  let ouverture = false;
  let lien: EtatLien | null = null;
  let pret = false;
  let ctrl = false;
  let taille = '';
  /** Sorties reçues avant de connaître le numéro du canal. */
  let avance: { canal: string; donnees: string }[] = [];

  // Une seule écriture à la fois : l'ordre des touches est gardé. Une file par canal :
  // une écriture restée sans réponse pendant une coupure ne bloque pas le canal suivant.
  let file: { attente: string[]; occupee: boolean } = { attente: [], occupee: false };
  async function ecrire(donnees: string): Promise<void> {
    if (canal === null) return;
    defile.scrollTop = defile.scrollHeight;
    const cible = canal;
    const f = file;
    f.attente.push(donnees);
    if (f.occupee) return;
    f.occupee = true;
    while (f.attente.length && canal === cible) {
      try {
        await ctx.moteur.ecrire({ canal: cible, donnees: f.attente.shift()! });
      } catch (e) {
        f.attente = [];
        if (canal === cible) ctx.message(ERREURS[rejet(e).code]);
      }
    }
    f.occupee = false;
  }

  function armerCtrl(oui: boolean): void {
    ctrl = oui;
    toucheCtrl.setAttribute('aria-pressed', String(oui));
    lettres.hidden = !oui;
  }

  xterm.onData((texte) => {
    // Les réponses automatiques de xterm commencent par Échap : Ctrl ne les concerne pas.
    if (ctrl && !texte.startsWith('\x1b')) {
      const change = avecCtrl(texte);
      armerCtrl(false);
      if (change !== null) texte = change;
    }
    void ecrire(texteVersBase64(texte));
  });
  xterm.onBinary((texte) => void ecrire(versBase64(Uint8Array.from(texte, (c) => c.charCodeAt(0)))));

  /**
   * Le clavier d'Android garde un mot « en composition » jusqu'à l'espace. Avant une touche
   * spéciale, ce mot doit partir : `cd Doc` puis Tab. Une touche vide le fait envoyer par
   * xterm, puis vider le champ termine la composition côté clavier.
   */
  function finirMot(): void {
    if (!compose || !xterm.textarea) return;
    compose = false;
    xterm.textarea.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true }));
    xterm.textarea.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
    xterm.textarea.value = '';
  }
  let compose = false;

  /**
   * Le texte du clavier à l'écran, de la dictée et des suggestions est lu dans `input`.
   * xterm compare le champ juste après la touche : la lettre arrive parfois plus tard, et se perd.
   */
  function ecouterClavier(champ: HTMLTextAreaElement): void {
    xterm.attachCustomKeyEventHandler((e) => compose || !e.isTrusted || e.keyCode !== 229);
    /** Dernière touche enfoncée. En tapant vite, la suivante descend avant que celle-ci remonte. */
    let touche: string | null = null;
    let finMot = false;
    champ.addEventListener('keydown', (e) => {
      // 229 : clavier à l'écran, le texte arrive seulement avec `input`.
      if (e.isTrusted) touche = e.keyCode === 229 ? null : e.code;
    });
    champ.addEventListener('keyup', (e) => {
      if (e.code === touche) touche = null;
    });
    champ.addEventListener('compositionstart', () => (compose = true));
    champ.addEventListener('compositionend', () => {
      compose = false;
      finMot = true;
      setTimeout(() => (finMot = false));
    });
    champ.addEventListener('input', (evenement) => {
      const e = evenement as InputEvent;
      // Après Ctrl, la première lettre part tout de suite, sans attendre la fin du mot.
      if (compose) {
        if (ctrl && e.data) setTimeout(finirMot);
        return;
      }
      if (touche !== null || finMot) return;
      if (e.inputType === 'insertText' && e.data) xterm.input(e.data);
      else if (e.inputType === 'deleteContentBackward') xterm.input('\x7f');
      else if (e.inputType === 'insertLineBreak') xterm.input('\r');
    });
  }

  const touche = (texte: string | SVGSVGElement, etiquette: string, action: () => void) => {
    const b = bouton(
      texte,
      'touche',
      () => {
        finirMot();
        action();
      },
      { 'aria-label': etiquette },
    );
    // Garder le focus dans le terminal, sinon le clavier se ferme.
    b.addEventListener('pointerdown', (e) => e.preventDefault());
    b.addEventListener('mousedown', (e) => e.preventDefault());
    return b;
  };
  const envoyer = (suite: string) => void ecrire(texteVersBase64(suite));
  const toucheFleche = (etiquette: string, sens: Fleche) =>
    touche(icone(sens, 22), etiquette, () => {
      envoyer(fleche(sens, xterm.modes.applicationCursorKeysMode, ctrl));
      armerCtrl(false);
    });
  const toucheCtrl = touche('Ctrl', 'Ctrl', () => armerCtrl(!ctrl));
  toucheCtrl.setAttribute('aria-pressed', 'false');
  lettres.append(
    ...LETTRES.map((l) =>
      touche(l, `Ctrl ${l}`, () => {
        envoyer(avecCtrl(l)!);
        armerCtrl(false);
      }),
    ),
  );
  const clavier = el(
    'div',
    { classe: 'touches', attributs: { role: 'group', 'aria-label': 'Touches spéciales' } },
    toucheCtrl,
    touche('Tab', 'Tab', () => envoyer('\t')),
    touche('Esc', 'Échap', () => envoyer('\x1b')),
    toucheFleche('Haut', 'haut'),
    toucheFleche('Bas', 'bas'),
    toucheFleche('Gauche', 'gauche'),
    toucheFleche('Droite', 'droite'),
  );

  /** Au début, et après une longue coupure : le laptop renvoie tout le contenu. */
  async function attacher(): Promise<void> {
    if (!pret || ouverture || canal !== null || !ctx.actif) return;
    ouverture = true;
    avance = [];
    const { cols, rows } = xterm;
    taille = `${cols}x${rows}`;
    try {
      const recu = await ctx.moteur.ouvrirTerminal({ id, colonnes: cols, lignes: rows });
      if (!ctx.actif) {
        ctx.moteur.detacher(recu).catch(() => {});
        return;
      }
      canal = recu.canal;
      file = { attente: [], occupee: false };
      xterm.reset();
      for (const s of avance) if (s.canal === canal) xterm.write(depuisBase64(s.donnees));
      redimensionner();
      prevoirHistorique();
      // Le bouton « Réessayer » a disparu avec le focus.
      if (document.activeElement === document.body) xterm.focus();
    } catch (e) {
      const { code } = rejet(e);
      if (code === 'non_connecte') return;
      partir(code === 'introuvable' ? 'terminal_ferme' : code);
    } finally {
      ouverture = false;
      avance = [];
    }
  }

  // Historique local. Tant qu'il n'est pas arrivé, ou si une application gère l'écran, le geste va au laptop.
  let anciennes: string[] = [];
  let style: Style = {};
  let ancienLaptop = false;
  let lecture = false;
  let sale = false;
  let prevue = 0;
  let premiereSortie = 0;

  const enBas = () => defile.scrollTop + defile.clientHeight >= defile.scrollHeight - 4;

  function dessiner(texte: string): HTMLElement {
    const lu = lireLigne(texte, style);
    style = lu.style;
    const ligne = el('div');
    for (const m of lu.morceaux) {
      const s = m.style;
      if (!Object.values(s).some(Boolean)) {
        ligne.append(m.texte);
        continue;
      }
      const bout = el('span', {}, m.texte);
      const texteCouleur = s.inverse ? (s.fond ?? '#08191d') : s.texte;
      const fond = s.inverse ? (s.texte ?? '#e6f1ef') : s.fond;
      if (texteCouleur) bout.style.color = texteCouleur;
      if (fond) bout.style.backgroundColor = fond;
      if (s.gras) bout.style.fontWeight = '700';
      if (s.pale) bout.style.opacity = '0.6';
      if (s.italique) bout.style.fontStyle = 'italic';
      if (s.souligne || s.barre) bout.style.textDecoration = `${s.souligne ? 'underline' : ''} ${s.barre ? 'line-through' : ''}`;
      if (s.cache) bout.style.visibility = 'hidden';
      ligne.append(bout);
    }
    // Une ligne vide garde sa hauteur.
    if (!ligne.textContent) ligne.append('\u00a0');
    return ligne;
  }

  function ranger(recues: string[]): void {
    const suivre = enBas();
    const parties = decalage(anciennes, recues);
    if (parties < 0) {
      // Tout refaire ferait sauter le texte en cours de lecture : attendre le retour en bas.
      if (!suivre) return void (sale = true);
      style = {};
      passe.replaceChildren(...recues.map(dessiner));
      anciennes = recues;
    } else {
      passe.append(...recues.slice(anciennes.length - parties).map(dessiner));
      if (suivre) {
        for (let i = 0; i < parties; i++) passe.firstChild!.remove();
        anciennes = recues;
      } else anciennes = [...anciennes.slice(0, parties), ...recues];
    }
    if (suivre) defile.scrollTop = defile.scrollHeight;
  }

  async function lireHistorique(): Promise<void> {
    premiereSortie = 0;
    if (ancienLaptop || !ctx.actif || canal === null) return;
    if (lecture) return void (sale = true);
    lecture = true;
    sale = false;
    try {
      const h = await ctx.moteur.historique({ id });
      const recues = h.plein ? [] : await decompresser(depuisBase64(h.lignes));
      if (!ctx.actif) return;
      const change = defile.classList.contains('distant') !== h.plein;
      defile.classList.toggle('distant', h.plein);
      if (h.plein) return;
      if (change) defile.scrollTop = defile.scrollHeight;
      ranger(recues);
    } catch (e) {
      if (rejet(e).code === 'version') ancienLaptop = true;
    } finally {
      lecture = false;
      if (sale && enBas()) prevoirHistorique();
    }
  }

  /** Quand la sortie se calme, ou toutes les 2 secondes si elle continue. */
  function prevoirHistorique(): void {
    if (ancienLaptop) return;
    const maintenant = performance.now();
    premiereSortie ||= maintenant;
    clearTimeout(prevue);
    prevue = window.setTimeout(() => void lireHistorique(), Math.max(0, Math.min(300, premiereSortie + 2000 - maintenant)));
  }

  defile.addEventListener('scroll', () => {
    if (sale && !lecture && enBas()) prevoirHistorique();
  }, { passive: true });

  function partir(raison?: keyof typeof ERREURS): void {
    if (!ctx.actif) return;
    const texte = raison && ERREURS[raison];
    if (texte) ctx.message(texte);
    ctx.aller(accueil);
  }

  function redimensionner(): void {
    if (!pret || !ecran.clientWidth || !ecran.clientHeight) return;
    ajuster.fit();
    // La même hauteur de ligne que l'écran en direct.
    const lignes = ecran.querySelector('.xterm-screen');
    if (lignes) passe.style.lineHeight = `${lignes.clientHeight / xterm.rows}px`;
    const nouvelle = `${xterm.cols}x${xterm.rows}`;
    if (canal === null || nouvelle === taille) return;
    taille = nouvelle;
    ctx.moteur.redimensionner({ canal, colonnes: xterm.cols, lignes: xterm.rows }).catch(() => {});
  }

  ctx.sur('sortie', (s) => {
    if (s.canal === canal) {
      xterm.write(depuisBase64(s.donnees));
      prevoirHistorique();
    } else if (ouverture) avance.push(s);
  });
  ctx.sur('canalFerme', (c) => {
    if (c.canal !== canal) return;
    canal = null;
    if (c.raison === 'non_connecte') {
      // Le lien peut déjà être revenu : l'ancien canal est seulement remplacé.
      if (ctx.etat.lien === 'connecte') window.setTimeout(() => void attacher(), 500);
    } else partir(c.raison);
  });
  ctx.sur('terminaux', ({ terminaux }) => {
    const t = terminaux.find((x) => x.id === id);
    if (!t) return;
    entete.textContent = propre(t.nom);
    dossier.textContent = propre(t.dossier);
  });

  function etat(e: Etat = ctx.etat): void {
    if (e.lien === lien) return;
    lien = e.lien;
    if (lien === 'connecte') {
      bandeau.replaceChildren();
      void attacher();
    } else if (lien === 'deconnecte') {
      bandeau.replaceChildren(
        el('span', {}, e.erreur ? `Déconnecté. ${erreurConnexion(e.erreur).titre}` : 'Déconnecté'),
        bouton('Réessayer', 'bouton second', () => reessayer(ctx)),
      );
    } else {
      bandeau.replaceChildren(el('span', {}, 'Reconnexion… Les commandes continuent sur le laptop.'));
    }
  }

  // Pour vim ou less, et avant l'arrivée de l'historique : le geste devient une molette pour tmux.
  let doigt: number | null = null;
  ecran.addEventListener('touchstart', (e) => (doigt = e.touches.length === 1 ? e.touches[0]!.clientY : null), { passive: true });
  ecran.addEventListener(
    'touchmove',
    (e) => {
      if (doigt === null || !defile.classList.contains('distant')) return;
      e.preventDefault();
      // Sans souris, xterm changerait la molette en flèches : elles rappelleraient d'anciennes commandes.
      if (xterm.modes.mouseTrackingMode === 'none' && xterm.buffer.active.type === 'alternate') return;
      const { clientX, clientY } = e.touches[0]!;
      xterm.element?.dispatchEvent(
        new WheelEvent('wheel', { deltaY: doigt - clientY, clientX, clientY, bubbles: true, cancelable: true }),
      );
      doigt = clientY;
    },
    { passive: false },
  );
  ecran.addEventListener(
    'paste',
    (e) => {
      e.preventDefault();
      e.stopPropagation();
      xterm.paste(collage(e.clipboardData?.getData('text/plain') ?? ''));
    },
    { capture: true },
  );

  let minuteur = 0;
  const observateur = new ResizeObserver(() => {
    clearTimeout(minuteur);
    minuteur = window.setTimeout(redimensionner, 80);
  });

  // La police doit être prête avant la mesure des caractères.
  void Promise.all([document.fonts.load(POLICE), document.fonts.load(`bold ${POLICE}`)])
    .catch(() => {})
    .then(() => {
      if (!ctx.actif) return;
      xterm.open(ecran);
      const champ = xterm.textarea!;
      champ.setAttribute('autocomplete', 'off');
      champ.setAttribute('aria-label', 'Écrire dans le terminal');
      ecouterClavier(champ);
      pret = true;
      ajuster.fit();
      observateur.observe(ecran);
      xterm.focus();
      etat();
    });

  ctx.moteur
    .terminaux()
    .then(({ terminaux }) => {
      const t = terminaux.find((x) => x.id === id);
      if (!t || !ctx.actif) return;
      entete.textContent = propre(t.nom);
      dossier.textContent = propre(t.dossier);
    })
    .catch(() => {});

  return {
    element: el(
      'div',
      'cadre terminal',
      el(
        'header',
        'simple',
        bouton(icone('retour'), 'rond-bouton', () => partir(), { 'aria-label': 'Retour aux terminaux' }),
        el('div', 'noms', entete, dossier),
        bouton(icone('fermer'), 'rond-bouton', () => void fermerTerminal(ctx, id), { 'aria-label': 'Fermer ce terminal' }),
      ),
      bandeau,
      el('main', 'xterm-zone', defile),
      lettres,
      clavier,
    ),
    etat,
    retour() {
      partir();
      return true;
    },
    fermer() {
      clearTimeout(minuteur);
      clearTimeout(prevue);
      observateur.disconnect();
      if (canal !== null) ctx.moteur.detacher({ canal }).catch(() => {});
      canal = null;
      xterm.dispose();
    },
  };
}
