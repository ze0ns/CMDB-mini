#!/usr/bin/env bash
# Генерация самоподписанного TLS-сертификата для dev/staging.
# В проде заменить на сертификат внутреннего CA / Let's Encrypt.
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)/certs"
mkdir -p "$DIR"

if [[ -f "$DIR/cmdb.crt" && -f "$DIR/cmdb.key" ]]; then
  echo "Сертификаты уже есть: $DIR/cmdb.crt"
  exit 0
fi

openssl req -x509 -newkey rsa:2048 -nodes -days 825 \
  -keyout "$DIR/cmdb.key" -out "$DIR/cmdb.crt" \
  -subj "/CN=localhost/O=CMDB Portal" \
  -addext "subjectAltName=DNS:localhost,IP:127.0.0.1"

echo "Создано: $DIR/cmdb.crt, $DIR/cmdb.key"
