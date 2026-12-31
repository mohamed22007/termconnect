import { App } from '@capacitor/app';
import { registerPlugin } from '@capacitor/core';
import type { CapacitorBarcodeScannerPlugin } from '@capacitor/barcode-scanner';

/** Ce que les écrans demandent à Android, en dehors du moteur. */
export interface Telephone {
  /** Texte du QR code, ou la raison : annulé, appareil photo refusé, autre panne. */
  scanner(): Promise<{ texte: string } | { raison: 'annule' | 'camera' | 'panne' }>;
  surRetour(suite: () => void): void;
  /** Quitte l'écran sans couper la connexion. */
  reduire(): Promise<void>;
}

// Le module du plugin embarque un lecteur pour navigateur, inutile ici : seul son type est importé.
const Lecteur = registerPlugin<CapacitorBarcodeScannerPlugin>('CapacitorBarcodeScanner');

// Valeurs du plugin : QR code, appareil photo arrière, portrait.
const OPTIONS = {
  hint: 0,
  cameraDirection: 1,
  scanOrientation: 1,
  scanInstructions: 'Visez le QR code affiché par le laptop',
  scanButton: false,
  scanText: ' ',
  cancelButtonAccessibilityLabel: 'Annuler',
  torchButtonOnAccessibilityLabel: 'Éteindre la lampe',
  torchButtonOffAccessibilityLabel: 'Allumer la lampe',
  android: { scanningLibrary: 'zxing' },
} as unknown as Parameters<CapacitorBarcodeScannerPlugin['scanBarcode']>[0];

export const telephone: Telephone = {
  async scanner() {
    try {
      return { texte: (await Lecteur.scanBarcode(OPTIONS)).ScanResult };
    } catch (erreur) {
      const code = (erreur as { code?: string }).code;
      if (code === 'OS-PLUG-BARC-0006') return { raison: 'annule' };
      return { raison: code === 'OS-PLUG-BARC-0007' ? 'camera' : 'panne' };
    }
  },
  surRetour(suite) {
    void App.addListener('backButton', suite);
  },
  reduire: () => App.minimizeApp(),
};
