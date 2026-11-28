#!/usr/bin/env bash
# Aggiornamento sicuro di SMM Gestionale sul server.
#
#   cd ~/AppData/smm-gestionale && ./deploy.sh
#
# 1. si ferma se ci sono modifiche locali non committate, poi git pull --ff-only
# 2. si ferma se trova copie di file con suffisso _0, _1, ... (sincronizzazioni/copie della cartella)
# 3. backup del database in ~/AppData/smm-backup-deploy/ (ultimi 10; i più vecchi vengono SPOSTATI
#    in ~/AppData/smm-scarti-<data>/backup-deploy/, mai cancellati):
#    - backend acceso: API backup di sqlite3 dentro il container
#    - backend spento: copia del file dal volume (container fermo, nessuno scrive)
# 4. docker compose --env-file sd.env up -d --build
# 5. attende fino a 2 minuti che il backend sia healthy; altrimenti mostra le ultime 60 righe di log
#
# Non cancella mai file, database o volumi. Il volume del database è "smm-gestionale_smm_data"
# grazie a "name: smm-gestionale" in docker-compose.yml.
set -euo pipefail

cd "$(dirname "$0")"
ENV_FILE="sd.env"
BACKEND="smm-gestionale-backend"
FRONTEND="smm-gestionale-frontend"
STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP_DIR="$HOME/AppData/smm-backup-deploy"
KEEP_BACKUPS=10
# Configurazione del CLIENT docker: cartella dedicata dell'utente.
# NON usare $HOME/.docker: su ZimaOS /DATA/.docker è la cartella dati del motore Docker
# (containers, volumes, image) e non va mai toccata.
DOCKER_CLI_DIR="$HOME/.docker-cli"

say() { printf '\n==> %s\n' "$*"; }
fail() { printf '\nERRORE: %s\n' "$*" >&2; exit 1; }

if [ ! -d "$DOCKER_CLI_DIR" ]; then
  echo "Creo $DOCKER_CLI_DIR (cartella di configurazione del client docker, di proprietà di $(id -un))"
  # sudo: $HOME (/DATA) è di root, quindi serve per creare la cartella; proprietario = utente, permessi 700.
  sudo install -d -m 700 -o "$(id -u)" -g "$(id -g)" "$DOCKER_CLI_DIR"
fi
# Tutti i comandi docker passano da sudo (sul server docker richiede i permessi di root).
dk() { sudo DOCKER_CONFIG="$DOCKER_CLI_DIR" docker "$@"; }
dc() { sudo DOCKER_CONFIG="$DOCKER_CLI_DIR" docker compose --env-file "$ENV_FILE" "$@"; }

[ -f "$ENV_FILE" ] || fail "manca $ENV_FILE nella cartella del progetto (resta solo sul server, non è su GitHub)"
[ -d .git ] || fail "questa cartella non è un repository Git collegato a GitHub"

# ------------------------------------------------------------------------------ 1. git pull
say "1/5 Aggiornamento del codice (git pull --ff-only)"
if [ -n "$(git status --porcelain --untracked-files=normal)" ]; then
  git status --short
  fail "ci sono modifiche locali non committate: committale/pushale o spostale prima (nessun pull fatto)"
fi
git pull --ff-only || fail "git pull --ff-only non riuscito (storia divergente): nessun file è stato modificato"
git log -1 --oneline

# ------------------------------------------------------------------------------ 2. copie _0/_1
say "2/5 Controllo copie duplicate (_0, _1, ...)"
dups=()
while IFS= read -r -d '' f; do
  dir="$(dirname "$f")"; base="$(basename "$f")"
  if [[ "$base" =~ ^_[0-9]+(\..+)$ ]]; then              # _0.gitignore  -> .gitignore
    orig="${BASH_REMATCH[1]}"
  elif [[ "$base" =~ ^(.+)_[0-9]+(\.[^.]+)?$ ]]; then    # Dockerfile_1, App_0.js -> Dockerfile, App.js
    orig="${BASH_REMATCH[1]}${BASH_REMATCH[2]}"
  else
    continue
  fi
  # Copia se: suffisso di una sola cifra (_0.._9), oppure esiste l'originale accanto, oppure è una
  # migrazione (due file con lo stesso numero bloccano l'avvio del backend).
  if [[ "$base" =~ _[0-9](\.[^.]+)?$ ]] || [[ "$base" =~ ^_[0-9]\. ]] || [ -e "$dir/$orig" ] \
     || [[ "$dir" == *backend/migrations ]]; then
    dups+=("$f")
  fi
done < <(find . \( -name node_modules -o -name .git -o -name .venv -o -name '.venv-*' -o -name __pycache__ \
                  -o -name build -o -name .pytest_cache \) -prune -o -type f -name '*_[0-9]*' -print0)
if [ "${#dups[@]}" -gt 0 ]; then
  printf '  %s\n' "${dups[@]}"
  fail "trovate copie duplicate: spostale in ~/AppData/smm-scarti-<data>/ (non cancellarle) e rilancia ./deploy.sh"
fi
echo "  nessuna copia trovata"

# ------------------------------------------------------------------------------ 3. backup
say "3/5 Backup del database in $BACKUP_DIR"
mkdir -p "$BACKUP_DIR"
TARGET="$BACKUP_DIR/smm-$STAMP.db"
PART="$TARGET.part"
# Lo script Python scrive il database su stdout: il file sull'host è dell'utente, nessun file temporaneo
# nel volume. backup() verso un database in memoria dà una copia coerente anche con l'app in funzione.
read -r -d '' PY_DUMP <<'PY' || true
import os, sqlite3, sys
db = os.environ["DATABASE_URL"].split("sqlite:///", 1)[1]
if not os.path.exists(db) or os.path.getsize(db) == 0:
    sys.stderr.write("nessun database da copiare (primo avvio)\n"); sys.exit(3)
src = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
mem = sqlite3.connect(":memory:")
src.backup(mem); src.close()
sys.stdout.buffer.write(mem.serialize()); sys.stdout.flush()
PY
health="$(dk inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$BACKEND" 2>/dev/null || echo assente)"
rc=0
if [ "$health" = "healthy" ]; then
  echo "  backend in funzione: backup con l'API sqlite3 dentro il container"
  dc exec -T backend python -c "$PY_DUMP" > "$PART" || rc=$?
else
  echo "  backend non in funzione ($health): lo fermo e copio il database dal volume"
  dc stop backend >/dev/null 2>&1 || true
  # compose run usa l'immagine esistente con il volume /data, senza avviare l'app né le migrazioni.
  dc run --rm --no-deps -T --entrypoint python backend -c "$PY_DUMP" > "$PART" || rc=$?
fi
if [ "$rc" -eq 3 ]; then
  mv "$PART" "$BACKUP_DIR/.vuoto-$STAMP.part"; echo "  primo avvio: nessun database, backup saltato"
elif [ "$rc" -ne 0 ]; then
  fail "backup non riuscito (codice $rc): deploy interrotto, nulla è stato aggiornato nei container"
else
  check="$(sqlite3 "$PART" 'PRAGMA integrity_check;' 2>&1 || true)"
  [ "$check" = "ok" ] || fail "il backup $PART non è valido ($check): deploy interrotto"
  mv "$PART" "$TARGET"
  echo "  backup creato: $TARGET ($(du -h "$TARGET" | cut -f1))"
fi
# Tiene gli ultimi $KEEP_BACKUPS: i più vecchi vengono spostati, non cancellati.
mapfile -t old < <(ls -1t "$BACKUP_DIR"/smm-*.db 2>/dev/null | tail -n +$((KEEP_BACKUPS + 1)))
if [ "${#old[@]}" -gt 0 ]; then
  SCARTI="$HOME/AppData/smm-scarti-$(date +%Y%m%d)/backup-deploy"
  mkdir -p "$SCARTI"; mv -- "${old[@]}" "$SCARTI"/
  echo "  ${#old[@]} backup più vecchi spostati in $SCARTI"
fi

# ------------------------------------------------------------------------------ 4. avvio
say "4/5 Build e avvio dei container"
sudo DOCKER_CONFIG="$DOCKER_CLI_DIR" docker compose --env-file "$ENV_FILE" up -d --build

# ------------------------------------------------------------------------------ 5. health
say "5/5 Attendo che il backend sia healthy (max 2 minuti)"
status=""
for _ in $(seq 1 24); do
  status="$(dk inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$BACKEND" 2>/dev/null || echo assente)"
  [ "$status" = "healthy" ] && break
  if [ "$status" = "exited" ] || [ "$status" = "dead" ]; then break; fi
  sleep 5
done
if [ "$status" != "healthy" ]; then
  echo "  stato del backend: $status"
  echo "----- ultime 60 righe di log del backend -----"
  dc logs --tail 60 backend || true
  fail "il backend non è healthy (backup del database: $TARGET)"
fi
echo "  backend: healthy"
for _ in $(seq 1 12); do
  fstatus="$(dk inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$FRONTEND" 2>/dev/null || echo assente)"
  [ "$fstatus" = "healthy" ] && break
  sleep 5
done
echo "  frontend: $fstatus"
say "Aggiornamento completato"
