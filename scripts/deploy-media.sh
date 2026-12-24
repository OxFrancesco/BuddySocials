#!/usr/bin/env bash
# Publishes media-worker/ (file uploads and downloads, stored in R2) for one environment:
#   scripts/deploy-media.sh dev     https://socials-media-dev.buddytools.org, bucket buddysocials-media-dev
#   scripts/deploy-media.sh prod    https://socials-media.buddytools.org, bucket buddysocials-media
# Needs the `cf` CLI, signed in. The Worker's MEDIA_SECRET must equal the Convex deployment's: put it in the
# environment to set it, or leave it out to keep the Worker's current one.
#
# buddytools.org has a catch-all `*.buddytools.org/*` Worker route, so the Worker needs its own route
# as well as the domain; without it the domain serves 404s.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
export CLOUDFLARE_ACCOUNT_ID=${CLOUDFLARE_ACCOUNT_ID:-157a8b025a13404b16f11ad7078e53f1}
case ${1:-} in
  dev) name=buddysocials-media-dev host=socials-media-dev.buddytools.org ;;
  prod) name=buddysocials-media host=socials-media.buddytools.org ;;
  *) echo "Say which: dev or prod" >&2; exit 1 ;;
esac

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp -r "$root/media-worker" "$root/shared" "$work/"
cat > "$work/package.json" <<'EOF'
{ "name": "buddysocials-media", "private": true, "type": "module" }
EOF
cat > "$work/cloudflare.config.ts" <<EOF
import { bindings, defineConfig, triggers } from "cf/config";
import * as entrypoint from "./media-worker/index.ts" with { type: "cf-worker" };
export default defineConfig({
  worker: {
    name: "$name",
    compatibilityDate: "2026-11-01",
    // Links people import are fetched as the public internet sees them, never as this zone's own origins.
    compatibilityFlags: ["global_fetch_strictly_public"],
    entrypoint,
    domains: ["$host"],
    triggers: [triggers.fetch({ pattern: "$host/*", zone: "buddytools.org" })],
    workersDev: false,
    previewUrls: false,
    env: { FILES: bindings.r2({ name: "$name" }), MEDIA_SECRET: bindings.secret() },
  },
});
EOF
cd "$work"
cat > vite.config.ts <<'EOF'
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";
export default defineConfig({ plugins: [cloudflare()] });
EOF
npm i -D cf@1.2.0 vite@8.4.5 @cloudflare/vite-plugin@2.2.3 >/dev/null 2>&1
if [[ -n ${MEDIA_SECRET:-} ]]; then
  (umask 077 && printf '{"MEDIA_SECRET":"%s"}' "$MEDIA_SECRET" > secrets.json)
  npx cf deploy --secrets-file secrets.json
else
  npx cf deploy
fi
