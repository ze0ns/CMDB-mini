#!/usr/bin/env bash
# Создание корневого сертификата внутреннего УЦ (Internal CA) для CMDB Portal.
# УЦ используется для подписи серверных сертификатов портала (Этап 8).
#
# Материалы УЦ создаются в infra/certs/ (каталог исключён из git):
#   ca.key — приватный ключ УЦ (хранить строго конфиденциально!)
#   ca.crt — корневой сертификат (распространяется на клиентов для доверия)
#
# Повторный запуск ничего не пересоздаёт (идемпотентность). Для принудительного
# пересоздания (внимание: сломает доверие ко всем уже выпущенным сертификатам):
#   FORCE=1 ./infra/ca/gen_ca.sh
set -euo pipefail

DIR="$(cd "$(dirname "$0")/.." && pwd)/certs"
mkdir -p "$DIR"

CA_KEY="$DIR/ca.key"
CA_CRT="$DIR/ca.crt"

if [[ -f "$CA_KEY" && -f "$CA_CRT" && "${FORCE:-0}" != "1" ]]; then
  echo "Корневой УЦ уже существует: $CA_CRT"
  exit 0
fi

SUBJ="${CA_SUBJECT:-/C=RU/O=CMDB Portal/CN=CMDB Portal Internal Root CA}"
DAYS="${CA_DAYS:-3650}" # 10 лет

openssl genrsa -out "$CA_KEY" 4096
chmod 600 "$CA_KEY"
openssl req -x509 -new -nodes -sha256 -days "$DAYS" \
  -key "$CA_KEY" -out "$CA_CRT" -subj "$SUBJ" \
  -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
  -addext "keyUsage=critical,keyCertSign,cRLSign"

echo "Создан корневой УЦ: $CA_CRT (срок ${DAYS} дн.)"
