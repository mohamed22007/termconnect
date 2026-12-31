import { defineConfig } from 'vite';

// Le numéro de version vient du tag. Sans tag, c'est une version de développement.
const version = process.env.TERMCONNECT_VERSION || '0.0.0';

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(version) },
});
