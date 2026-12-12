#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../push-worker"

npm ci --no-audit --no-fund
wrangler=./node_modules/.bin/wrangler
identity=$("$wrangler" whoami)
if [[ "$identity" == *'You are not authenticated'* ]]; then
  echo 'Autorize a conta do Cloudflare Workers Free com wrangler login.' >&2
  exit 1
fi

get_database_id() {
  "$wrangler" d1 list --json | node -e '
    const list = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    process.stdout.write(list.find(item => item.name === "b3-push")?.uuid || "");
  '
}
database_id=$(get_database_id)
if [[ -z "$database_id" ]]; then
  "$wrangler" d1 create b3-push
  database_id=$(get_database_id)
fi

mkdir -p .wrangler
config=$(mktemp .wrangler/push-config.XXXXXX.json)
trap 'rm -f "$config"' EXIT
node - "$config" "$database_id" <<'JS'
const [file, id] = process.argv.slice(2);
if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('Identificador D1 inválido.');
require('node:fs').writeFileSync(file, JSON.stringify({
  name: 'b3-web-push',
  main: '../index.js',
  compatibility_date: '2026-11-28',
  workers_dev: true,
  triggers: { crons: ['*/15 * * * *'] },
  d1_databases: [{ binding: 'PUSH_DB', database_name: 'b3-push', database_id: id }]
}));
JS
"$wrangler" d1 execute b3-push --remote --file schema.sql --config "$config" --yes
deployment=$("$wrangler" deploy --config "$config")
printf '%s\n' "$deployment"

secrets=$("$wrangler" secret list --config "$config")
if ! node -e 'process.exit(JSON.parse(process.argv[1]).some(secret => secret.name === "B3_WEB_PUSH_VAPID") ? 0 : 1)' "$secrets"; then
  node -e '
    const {privateKey} = require("node:crypto").generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const {x,y,d} = privateKey.export({format:"jwk"});
    const publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(x,"base64url"), Buffer.from(y,"base64url")]).toString("base64url");
    process.stdout.write(JSON.stringify({publicKey,privateKey:d}));
  ' | "$wrangler" secret put B3_WEB_PUSH_VAPID --config "$config"
fi

endpoint=$(printf '%s\n' "$deployment" | node -e '
  const log = require("node:fs").readFileSync(0, "utf8");
  const url = log.match(/https:\/\/b3-web-push\.[a-z0-9-]+\.workers\.dev\b/)?.[0];
  if (!url) throw new Error("Ative o endereço workers.dev gratuito no projeto.");
  process.stdout.write(url + "/notifications");
')
curl -fsS --max-time 15 "$endpoint" | node -e '
  const config = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  if (!/^[A-Za-z0-9_-]{87}$/.test(config.publicKey || "")) process.exit(1);
'
node - "$endpoint" <<'JS'
require('node:fs').writeFileSync('../web-push.json', JSON.stringify({ endpoint: process.argv[2] }, null, 2) + '\n');
JS
echo 'Serviço conferido. Publique web-push.json pelo fluxo de Hosting.'
