#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
read -r -s -p "Grok HTTPS routine URL: " OKH_WEBHOOK_URL
echo
read -r -s -p "Grok webhook key: " OKH_WEBHOOK_KEY
echo
export OKH_WEBHOOK_URL OKH_WEBHOOK_KEY
exec node server/main.mjs --access grok
