#!/usr/bin/env bash
# Выпуск серверного TLS-сертификата портала, подписанного внутренним УЦ (Этап 8).
#
# Раньше здесь был самоподписанный сертификат. Теперь используется внутренний
# корневой УЦ (infra/ca/gen_ca.sh), что позволяет распространить ca.crt в доверие
# клиентам и избежать предупреждений браузера.
#
# Результат (в infra/certs/, каталог исключён из git):
#   cmdb.crt — серверный сертификат (nginx: /etc/nginx/certs/cmdb.crt)
#   cmdb.key — приватный ключ сервера
#   ca.crt   — корневой сертификат (выдать клиентам; публикуется по /ca.crt)
#
# Переменные:
#   SERVER_NAMES — SAN сертификата (по умолчанию DNS:localhost,IP:127.0.0.1)
#   CERT_CN      — CN сертификата (по умолчанию localhost)
#   CERT_DAYS    — срок действия (по умолчанию 825 дней, лимит браузеров)
#   FORCE=1      — перевыпустить сертификат, даже если он уже есть
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
DIR="$ROOT/certs"
mkdir -p "$DIR"

CA_KEY="$DIR/ca.key"
CA_CRT="$DIR/ca.crt"
CRT="$DIR/cmdb.crt"
KEY="$DIR/cmdb.key"

# 1. Корневой УЦ (создаётся один раз)
if [[ ! -f "$CA_KEY" || ! -f "$CA_CRT" ]]; then
  "$ROOT/ca/gen_ca.sh"
fi

# 2. Если серверный сертификат уже выпущен и не запрошено перевыпуска — выходим
if [[ -f "$CRT" && -f "$KEY" && "${FORCE:-0}" != "1" ]]; then
  echo "Сертификаты уже есть: $CRT"
  exit 0
fi

SERVER_NAMES="${SERVER_NAMES:-DNS:localhost,IP:127.0.0.1}"
CERT_CN="${CERT_CN:-localhost}"
CERT_DAYS="${CERT_DAYS:-825}"

CSR="$(mktemp)"
EXT="$(mktemp)"
trap 'rm -f "$CSR" "$EXT"' EXIT

# 3. Приватный ключ + CSR сервера
openssl genrsa -out "$KEY" 2048
chmod 600 "$KEY"
openssl req -new -sha256 -key "$KEY" -out "$CSR" \
  -subj "/C=RU/O=CMDB Portal/CN=${CERT_CN}"

# 4. Расширения: это серверный сертификат (не CA), только для serverAuth
cat > "$EXT" <<EOF
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=${SERVER_NAMES}
subjectKeyIdentifier=hash
authorityKeyIdentifier=keyid,issuer
EOF

# 5. Подпись корневым УЦ
openssl x509 -req -in "$CSR" -CA "$CA_CRT" -CAkey "$CA_KEY" -CAcreateserial \
  -out "$CRT" -days "$CERT_DAYS" -sha256 -extfile "$EXT"

echo "Выпущен серверный сертификат: $CRT"
echo "  CN=${CERT_CN}, SAN=${SERVER_NAMES}, срок ${CERT_DAYS} дн."
echo "  Подписан УЦ: $CA_CRT"
echo
echo "Проверка цепочки:  openssl verify -CAfile $CA_CRT $CRT"
