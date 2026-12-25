import { bindings, defineConfig, defineWorker } from '@cloudflare/config';

// The Help assistant's relay (docs/33). Before the first deploy, set the three values marked OWNER
// (see README.md). The model list is the one thing to change as free offerings change.
export default defineConfig({
  worker: defineWorker({
    name: 'coldchain-assistant-relay',
    compatibilityDate: '2026-12-01',
    entrypoint: './src/index.ts',
    // Served only on the custom domain below, so /admin is always behind Cloudflare Access.
    workersDev: false,
    // OWNER: the relay's address, e.g. 'help-relay.<your-domain>'. The box's DEFAULT_RELAY_URL must match it.
    domains: [],
    env: {
      DB: bindings.d1({ name: 'coldchain-assistant-relay' }),
      DAILY_LIMIT: bindings.text('50'),
      UPSTREAMS: bindings.text(
        JSON.stringify([
          {
            name: 'openrouter',
            url: 'https://openrouter.ai/api/v1/chat/completions',
            model: 'nvidia/nemotron-3-ultra-550b-a55b:free',
            key_secret: 'OPENROUTER_API_KEY',
          },
        ]),
      ),
      // OWNER: your Cloudflare Access team domain and the /admin application's AUD tag.
      ACCESS_TEAM_DOMAIN: bindings.text('REPLACE-ME.cloudflareaccess.com'),
      ACCESS_AUD: bindings.text('REPLACE-ME'),
      OPENROUTER_API_KEY: bindings.secret(),
    },
  }),
});
