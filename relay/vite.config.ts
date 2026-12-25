import { defineConfig } from 'vite';
import { cloudflare } from '@cloudflare/vite-plugin';

// cf build / cf dev run Vite with the Cloudflare plugin, which reads cloudflare.config.ts.
export default defineConfig({ plugins: [cloudflare()] });
