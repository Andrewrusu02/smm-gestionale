#!/usr/bin/env bash
# Aggiornamento sicuro di SMM Gestionale sul server.
#
#   ./deploy.sh
#
# 1. git pull --ff-only (si ferma con modifiche locali o se il pull non è un fast-forward)
# 2. si ferma se trova copie di file con suffisso _0, _1, ... (sincronizzazioni della cartella)
# 3. backup del database: con l'API backup di sqlite3 dentro il container se è in esecuzione,
#    altrimenti copia del file dal volume (con il container fermo nessuno sta scrivendo)
# 4. docker compose up -d --build
# 5. attende che il backend sia healthy (max 2 minuti); se non lo diventa mostra le ultime 60 righe di log
#
# Non cancella mai file, database o volumi.
set -euo pipefail

cd "$(dirname "$0")"
ENV_FILE="sd.env"
BACKEND="smm-gestionale-backend"
FRONTEND="smm-gestionale-frontend"
STAMP="$(date +%Y%m%d-%H%M%S)"

say() { printf '\n==> %s\n' "$*"; }
fail() { printf '\nERRORE: %s\n' "$*" >&2; exit 1; }
# Ogni comando docker passa da qui: sudo serve perché sul server docker richiede i permessi di root;
# DOCKER_CONFIG mantiene la configurazione docker dell'utente (credenziali, plugin compose).
dc() { sudo DOCKER_CONFIG="$HOME/.docker" docker compose --env-file "$ENV_FILE" "$@"; }
dk() { sudo DOCKER_CONFIG="$HOME/.docker" docker "$@"; }
# git del sistema se c'è (ZimaOS di solito non lo ha), altrimenti git dentro un container usa-e-getta
# (immagine alpine/git) con i permessi del tuo utente, così i file restano tuoi.
if command -v git >/dev/null 2>&1; then
  g() { git "$@"; }
else
  g() { dk run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD":/repo -w /repo alpine/git \
          -c safe.directory=/repo -c core.autocrlf=false "$@"; }
fi

[ -f "$ENV_FILE" ] || fail "manca $ENV_FILE nella cartella del progetto"

# ------------------------------------------------------------------------------------------ 1. git pull
say "1/5 Aggiornamento del codice (git pull --ff-only)"
[ -d .git ] || fail "questa cartella non è un clone di GitHub: vedi 'Aggiornamenti sul server' nel README"
g diff --quiet && g diff --cached --quiet \
  || { g status --short; fail "ci sono modifiche locali ai file del repository: salvale o annullale prima (nessun pull fatto)"; }
g pull --ff-only || fail "git pull --ff-only non riuscito (conflitti o storia divergente): nessun file è stato modificato"
g log -1 --oneline

# ------------------------------------------------------------------------------------------ 2. copie _0/_1
say "2/5 Controllo copie duplicate (_0, _1, ...)"
dups=()
while IFS= read -r -d '' f; do
  dir="$(dirname "$f")"; base="$(basename "$f")"; ext="${base##*.}"; stem="${base%.*}"
  orig="${stem%_[0-9]*}"
  # Copia se esiste l'originale accanto (nome.ext) oppure se è una migrazione: due file con lo stesso numero
  # bloccherebbero l'avvio del backend.
  if [ -e "$dir/$orig.$ext" ] || [[ "$dir" == *backend/migrations ]]; then
    dups+=("$f")
  fi
done < <(find . \( -name node_modules -o -name .git -o -name .venv -o -name __pycache__ \) -prune -o \
              -type f -regextype posix-extended -regex '.*_[0-9]+\.[A-Za-z0-9]+$' -print0)
if [ "${#dups[@]}" -gt 0 ]; then
  printf '  %s\n' "${dups[@]}"
  fail "trovate copie duplicate: spostale fuori dal progetto (non cancellarle) e rilancia ./deploy.sh"
fi
echo "  nessuna copia trovata"

# ------------------------------------------------------------------------------------------ 3. backup
say "3/5 Backup del database"
BACKUP_NAME="pre-deploy-$STAMP.db"
health="$(dk inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$BACKEND" 2>/dev/null || echo assente)"
if [ "$health" = "healthy" ]; then
  echo "  backend in esecuzione: backup con l'API sqlite3 dentro il container"
  dc exec -T backend python - "$BACKUP_NAME" <<'PY'
import os, sqlite3, sys
db = os.environ["DATABASE_URL"].split("sqlite:///", 1)[1]
os.makedirs("/data/backups", exist_ok=True)
target = os.path.join("/data/backups", sys.argv[1])
src, dst = sqlite3.connect(db), sqlite3.connect(target)
with dst:
    src.backup(dst)
dst.close(); src.close()
print("  backup creato:", target, os.path.getsize(target), "byte")
PY
else
  # Fermo, assente o in errore (es. si riavvia in continuo): lo fermo così nessuno scrive durante la copia.
  echo "  backend non in funzione (${health:-fermo}): lo fermo e copio il file del database dal volume"
  dc stop backend >/dev/null 2>&1 || true
  # compose run usa l'immagine esistente con il volume /data montato, senza avviare l'app né le migrazioni.
  dc run --rm --no-deps -T --entrypoint python backend - "$BACKUP_NAME" <<'PY' || echo "  (nessuna immagine o volume ancora: primo avvio, backup saltato)"
import os, shutil, sys
db = os.environ["DATABASE_URL"].split("sqlite:///", 1)[1]
if not os.path.exists(db) or os.path.getsize(db) == 0:
    print("  nessun database da copiare (primo avvio)")
    sys.exit(0)
os.makedirs("/data/backups", exist_ok=True)
target = os.path.join("/data/backups", sys.argv[1])
shutil.copy2(db, target)
print("  copia creata:", target, os.path.getsize(target), "byte")
PY
fi

# ------------------------------------------------------------------------------------------ 4. avvio
say "4/5 Build e avvio dei container"
sudo DOCKER_CONFIG="$HOME/.docker" docker compose --env-file "$ENV_FILE" up -d --build

# ------------------------------------------------------------------------------------------ 5. health
say "5/5 Attendo che il backend sia healthy (max 2 minuti)"
status=""
for _ in $(seq 1 24); do
  status="$(dk inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$BACKEND" 2>/dev/null || echo assente)"
  [ "$status" = "healthy" ] && break
  [ "$status" = "exited" ] || [ "$status" = "dead" ] && break
  sleep 5
done
if [ "$status" != "healthy" ]; then
  echo "  stato del backend: $status"
  echo "----- ultime 60 righe di log del backend -----"
  dc logs --tail 60 backend || true
  fail "il backend non è healthy: il database non è stato toccato oltre alle migrazioni del runner (backup in /data/backups/$BACKUP_NAME)"
fi
echo "  backend: healthy"
echo "  frontend: $(dk inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$FRONTEND" 2>/dev/null || echo assente)"
echo "  migrazioni applicate:"
dc exec -T backend python - <<'PY'
import os, sqlite3
db = os.environ["DATABASE_URL"].split("sqlite:///", 1)[1]
for version, name in sqlite3.connect(db).execute("SELECT version, name FROM schema_migrations ORDER BY version"):
    print("   ", version, name)
PY
say "Aggiornamento completato"
