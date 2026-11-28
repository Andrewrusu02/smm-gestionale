"""Colore d'accento scelto dall'utente (Impostazioni → Profilo → Aspetto). Solo aggiunta di una colonna."""
from migrator import add_column


def upgrade(conn):
    add_column(conn, "users", "accent_color", "VARCHAR(7) NOT NULL DEFAULT '#3f3f46'")
