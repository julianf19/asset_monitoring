# asset-monitoring

Reads a heat pump over Modbus RTU through a Teltonika router, stores the values on my VPS, and shows
them on a dashboard (latest values + charts over 6 h / 24 h / 7 days / 30 days).

```
heat pump ──RS485 Modbus RTU──> Teltonika (Modbus Serial Client + Data to Server)
          ──HTTPS POST──> Caddy ──> app:/api/ingest ──> SQLite (data/monitoring.db) ──> dashboard
```

Router setup: [docs/teltonika.md](docs/teltonika.md).

## How it works

| File | |
| --- | --- |
| [src/routes/api/ingest/+server.ts](src/routes/api/ingest/+server.ts) | `POST` from the router, token-protected, accepts plain/gzip/deflate bodies |
| [src/lib/server/parse.ts](src/lib/server/parse.ts) | turns the router's JSON into `(name, time, value)`; tolerant because Teltonika does not document the exact format |
| [src/lib/points.ts](src/lib/points.ts) | the register map: which register is which value, its type (int16, uint32, float32, bit…), scale, label and unit. The only file to edit for the heat pump |
| [src/lib/server/decode.ts](src/lib/server/decode.ts) | raw 16-bit registers → values, following the map |
| [src/lib/server/db.ts](src/lib/server/db.ts) | SQLite: raw register `blocks` (kept forever), decoded `readings`, the last 7 days of raw bodies |
| [src/routes/+page.svelte](src/routes/+page.svelte) | dashboard |
| [src/routes/raw/](src/routes/raw/+page.svelte) | latest value of every register (to build the map), raw bodies received |

The router reads raw register blocks and doesn't know what they mean; the server decodes them.
Every block is stored raw, so when the map in `points.ts` changes (detected by a hash at startup),
all history is re-decoded. Storage: about 5 bytes per register per minute for the raw blocks
(60 registers ≈ 160 MB a year) plus about 20 bytes per decoded value.

## Develop

```sh
pnpm install
cp .env.example .env            # INGEST_TOKEN=dev-token
pnpm dev
INGEST_TOKEN=dev-token pnpm simulate -- --backfill 48    # fake heat pump: 48 h of history, then live
pnpm test
```

## Deploy (recipe: ~/dev/server/hetzner-fsn1/README.md)

1. GitHub repo `julianf19/asset-monitoring`, push, then `git tag v0.1.0 && git push origin v0.1.0`.
2. Cloudflare: `A monitoring → <server IPv4>`.
3. On the server:
   ```sh
   mkdir -p ~/asset-monitoring/data && sudo chown 1000:1000 ~/asset-monitoring/data
   echo "INGEST_TOKEN=$(openssl rand -hex 24)" > ~/asset-monitoring/.env && chmod 600 ~/asset-monitoring/.env
   # from the Mac: scp deploy/compose.yaml julian@<server IP>:asset-monitoring/
   cd ~/asset-monitoring && docker compose pull && docker compose up -d
   ```
4. Add [deploy/Caddyfile.snippet](deploy/Caddyfile.snippet) to `~/proxy/Caddyfile` (basic auth on the
   dashboard, `/api/ingest` open for the router), validate and reload Caddy.
5. Put the token in the router (docs/teltonika.md, step 3).
