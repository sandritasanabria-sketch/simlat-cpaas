#!/bin/sh
# Hace una copia de la base de datos al arrancar y luego cada 24 horas. Conserva las últimas 14.
set -eu
while true; do
  file="/backups/simlat-$(date -u +%Y%m%d-%H%M).sql.gz"
  if pg_dump -h postgres -U simlat simlat | gzip > "$file.tmp"; then
    mv "$file.tmp" "$file"
    echo "Copia creada: $file"
  else
    rm -f "$file.tmp"
    echo "Error creando la copia" >&2
  fi
  ls -1t /backups/simlat-*.sql.gz 2>/dev/null | tail -n +15 | xargs -r rm -f
  sleep 86400
done
