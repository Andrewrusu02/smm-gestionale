"""Colore del cliente nel calendario. Vuoto = colore assegnato in automatico (services.client_color)."""
from migrator import add_column


def upgrade(conn):
    add_column(conn, "clients", "color", "VARCHAR(7)")
