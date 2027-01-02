#!/usr/bin/env bash
# Respaldo consistente de SQLite (WAL) con retención: 7 diarios + 4 semanales.
# Uso: ./scripts-deploy/respaldo.sh [ruta-db] [carpeta-respaldo]
set -euo pipefail
DB="${1:-data/plataforma.db}"
DEST="${2:-respaldos}"
mkdir -p "$DEST/diario" "$DEST/semanal"
STAMP=$(date +%F_%H%M%S)
sqlite3 "$DB" ".backup '$DEST/diario/plataforma_$STAMP.db'"
find "$DEST/diario" -name '*.db' -mtime +7 -delete
if [ "$(date +%u)" = "1" ]; then # lunes: respaldo semanal
  cp "$DEST/diario/plataforma_$STAMP.db" "$DEST/semanal/"
  find "$DEST/semanal" -name '*.db' -mtime +28 -delete
fi
echo "respaldo OK: $DEST/diario/plataforma_$STAMP.db"
