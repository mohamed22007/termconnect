/** Petits outils pour construire les écrans. Un texte reste toujours du texte : jamais de HTML. */
export type Enfant = Node | string | null | false;

interface Options {
  classe?: string;
  clic?: () => void;
  attributs?: Record<string, string>;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  balise: K,
  options: Options | string = {},
  ...enfants: Enfant[]
): HTMLElementTagNameMap[K] {
  const { classe, clic, attributs } = typeof options === 'string' ? { classe: options } : options;
  const element = document.createElement(balise);
  if (classe) element.className = classe;
  if (clic) element.addEventListener('click', () => clic());
  for (const [nom, valeur] of Object.entries(attributs ?? {})) element.setAttribute(nom, valeur);
  element.append(...enfants.filter((e) => e !== null && e !== false));
  return element;
}

export function bouton(
  texte: Enfant,
  classe: string,
  clic: () => void,
  attributs: Record<string, string> = {},
): HTMLButtonElement {
  return el('button', { classe, clic, attributs: { type: 'button', ...attributs } }, texte);
}

/** Titre de l'écran. Il reçoit le focus à l'ouverture, pour que TalkBack le lise. */
export const titre = (texte: string): HTMLHeadingElement =>
  el('h1', { attributs: { tabindex: '-1' } }, texte);

const DESSINS = {
  retour: 'M15 5l-7 7 7 7',
  fermer: 'M6 6l12 12M18 6L6 18',
  haut: 'M12 19V6M6 12l6-6 6 6',
  bas: 'M12 5v13M6 12l6 6 6-6',
  gauche: 'M19 12H6M12 6l-6 6 6 6',
  droite: 'M5 12h13M12 6l6 6-6 6',
  coche: 'M5 13l5 5 9-11',
  alerte: 'M12 4v10M12 19v.5',
  reglages: 'M4 7h9M19 7h1M16 4.5v5M4 17h1M11 17h9M8 14.500v5',
  empreinte:
    'M5 8.500C6.500 5 9 3.500 12 3.500s5.500 1.500 7 5M4 13.500C4 8 7.500 6 12 6s8 2.500 8 7.500c0 1.500 0 2.500-.5 4M6.500 17.500c.5-1.500.5-2.500.5-4 0-3.500 2-5 5-5s5 2 5 5c0 2.500-.5 4.500-1.500 6.500M9 20c1-2 1-4 1-6.500 0-1.500 1-2.500 2-2.500s2 1 2 2.500c0 3-.5 5-2 7.500M12 13.500c0 2.500-.5 4-1 5.500',
};

export function icone(nom: keyof typeof DESSINS, taille = 24): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(taille));
  svg.setAttribute('height', String(taille));
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('icone');
  const trait = document.createElementNS(ns, 'path');
  trait.setAttribute('d', DESSINS[nom]);
  svg.append(trait);
  return svg;
}
