# The Help assistant's relay

The Cloudflare Worker between every store's ColdChain box and the free AI model (docs/33). It:

- holds the model's API key, so no key sits on a store PC;
- counts every request against the free account's daily limit, which all stores share;
- keeps each question (already scrubbed of names and numbers on the box) and the 👍/👎 on its answer;
- keeps the daily counts of refusals each store sends;
- serves `/admin` for the developer, behind Cloudflare Access.

It is not part of the pnpm workspace, the CI build or the client package. It is deployed with the `cf` CLI.

## Before the first deploy (owner)

1. **OpenRouter:** make a free account (no purchase) and an API key. In OpenRouter's privacy settings, allow the provider of the model in `cloudflare.config.ts`. The box sends only scrubbed text.
2. **The relay's address:** pick a hostname on a domain in your Cloudflare account and put it in `domains` in `cloudflare.config.ts`. Put the same `https://…` address in `DEFAULT_RELAY_URL` (`apps/api/src/modules/assistant/relay-client.ts`) before the release that ships Help.
3. **Cloudflare Access:** create a self-hosted Access application for `https://<the address>/admin*` that only lets you in. Put the team domain (`<team>.cloudflareaccess.com`) and the application's AUD tag in `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`.
4. **The database:** create the D1 database named `coldchain-assistant-relay` and apply `schema.sql` to it with the `cf d1` commands (`cf cli search "apply sql to a d1 database"` finds them).
5. **The key:** upload `OPENROUTER_API_KEY` as a secret (`cf deploy --secrets-file <file>`, or `npx wrangler secret put OPENROUTER_API_KEY --name coldchain-assistant-relay`).
6. **Deploy:** `cf deploy`.

## Each store

Open `/admin`, add the store, and copy the connection code shown once. In that store's ColdChain, Settings → Assistant, paste the code and switch Help on. Before switching any store on, run the test set (`scripts/assistant-eval/`) and have a native Urdu speaker read the answers.

## Changing the model

Edit `UPSTREAMS` in `cloudflare.config.ts` and deploy. Upstreams are tried in order, and the next one is used when one fails for any reason but a 429 (down, wrong key, model withdrawn). A 429 is never passed to the next upstream: OpenRouter's free limit covers the whole account.

## Tests

```
npm install
npm test
npm run typecheck
```

The tests run the relay against an in-memory SQLite (`node:sqlite`) in place of D1.
