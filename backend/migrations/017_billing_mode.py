"""Fatturazione unica del lavoro: tasks.billing_mode = 'incluso' | 'extra' | 'gratuito'.

Solo aggiunta di una colonna, valorizzata per i task esistenti senza cambiare il significato dei dati:
  1. subscription_included = 1        -> 'incluso'  (scalava già un credito del pacchetto)
  2. task collegato a un contenuto    -> 'incluso'  (il contenuto del calendario scalava già il credito)
  3. prezzo > 0                       -> 'extra'    (ha già il suo pagamento)
  4. tutti gli altri                  -> 'gratuito' (lavoro extra senza prezzo)
Nessun'altra colonna, prezzo o pagamento viene modificato. Si applica anche ai task nel cestino.
"""
from migrator import add_column


def upgrade(conn):
    add_column(conn, "tasks", "billing_mode", "VARCHAR(10)")
    conn.execute("""
        UPDATE tasks SET billing_mode = CASE
            WHEN subscription_included = 1 THEN 'incluso'
            WHEN post_id IS NOT NULL THEN 'incluso'
            WHEN COALESCE(price_charged_to_client, 0) > 0 THEN 'extra'
            ELSE 'gratuito'
        END
        WHERE billing_mode IS NULL
    """)
    conn.execute("CREATE INDEX IF NOT EXISTS ix_tasks_billing_mode ON tasks(billing_mode)")
