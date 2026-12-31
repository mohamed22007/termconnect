import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-ext-400.css';
import '@fontsource/jetbrains-mono/latin-700.css';
import '@fontsource/space-grotesk/latin-400.css';
import '@fontsource/space-grotesk/latin-ext-400.css';
import '@fontsource/space-grotesk/latin-700.css';
import '@fontsource/space-grotesk/latin-ext-700.css';
import { registerPlugin } from '@capacitor/core';
import { demarrer } from './app.ts';
import type { Moteur } from './moteur.ts';
import { telephone } from './telephone.ts';
import './style.css';

if (import.meta.env.PROD) {
  // Un plugin Capacitor répond à tous les noms, même `then` : ne jamais le renvoyer par une promesse.
  demarrer(registerPlugin<Moteur>('Moteur'), telephone);
} else {
  // Développement et tests : ce module est absent de la version publiée.
  const { faux } = await import('../dev/faux-moteur.ts');
  demarrer(faux.moteur, faux.telephone);
}
