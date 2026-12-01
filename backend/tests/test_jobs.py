"""Lavori unificati: POST/PUT/DELETE /api/jobs, crediti contati una sola volta, vecchie route coerenti."""
import sqlite3
from datetime import date, datetime, timedelta

import migrator
from tests.test_migrations import old_db

DAY = date.today() + timedelta(days=10)
AT = f"{DAY.isoformat()}T10:00:00"


def _client(client, h, package="standard", name="Cliente Lavori"):
    return client.post("/api/clients", headers=h, json={"name": name, "package": package}).json()


def _job(client, h, c, **kw):
    body = {"client_id": c["id"], "category": "reel", "title": "Reel lancio", "publish_at": AT, **kw}
    return client.post("/api/jobs", headers=h, json=body)


def _usage(client, h, c, kind="reel"):
    rows = client.get("/api/clients/basic", headers=h).json()
    usage = next(x for x in rows if x["id"] == c["id"])["usage"]
    return next(u for u in usage if u["type"] == kind)


def _payments(client, h, task_id):
    return [p for p in client.get("/api/payments", headers=h).json() if p["task_id"] == task_id]


def _posts(client, h, c):
    return client.get(f"/api/posts?client_id={c['id']}", headers=h).json()


def test_create_included_from_calendar(client, admin_headers):
    h = admin_headers
    c = _client(client, h)
    r = _job(client, h, c, billing_mode="incluso")
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["billing_mode"] == "incluso" and j["post_id"] and j["publish_at"] == AT
    assert j["due_date"] == DAY.isoformat()  # scadenza vuota = giorno di pubblicazione
    assert j["price"] == 0 and _payments(client, h, j["id"]) == []
    posts = _posts(client, h, c)
    assert len(posts) == 1 and posts[0]["task_id"] == j["id"] and posts[0]["billing_mode"] == "incluso"
    # Un solo credito: il contenuto e il suo task non vengono contati due volte.
    assert _usage(client, h, c)["used"] == 1
    # Compare in bacheca con entrambe le date.
    task = next(t for t in client.get("/api/tasks", headers=h).json() if t["id"] == j["id"])
    assert task["publish_at"] == AT and task["due_date"] == DAY.isoformat() and task["post_id"] == j["post_id"]


def test_create_extra_with_price_creates_payment_and_keeps_credits(client, admin_headers):
    h = admin_headers
    c = _client(client, h)
    r = _job(client, h, c, billing_mode="extra", price=40, due_date=(DAY - timedelta(days=1)).isoformat())
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["billing_mode"] == "extra" and j["price"] == 40 and j["due_date"] == (DAY - timedelta(days=1)).isoformat()
    pays = _payments(client, h, j["id"])
    assert [(p["amount"], p["kind"], p["due_date"]) for p in pays] == [(40, "single_job", j["due_date"])]
    assert _usage(client, h, c)["used"] == 0
    # Prezzo obbligatorio per il lavoro extra.
    r = _job(client, h, c, billing_mode="extra")
    assert r.status_code == 422 and r.json()["detail"]["code"] == "price_required"


def test_create_extra_with_discount(client, admin_headers):
    h = admin_headers
    c = _client(client, h)
    j = _job(client, h, c, billing_mode="extra", price=100, discount_type="percent", discount_value=10).json()
    assert j["price"] == 90 and j["list_price"] == 100
    assert [p["amount"] for p in _payments(client, h, j["id"])] == [90]


def test_create_free_job(client, admin_headers):
    h = admin_headers
    c = _client(client, h)
    j = _job(client, h, c, billing_mode="gratuito", price=50).json()
    assert j["billing_mode"] == "gratuito" and j["price"] == 0
    assert _payments(client, h, j["id"]) == [] and _usage(client, h, c)["used"] == 0


def test_credits_exhausted_then_extra(client, admin_headers):
    h = admin_headers
    c = _client(client, h)  # standard: 4 reel
    for i in range(4):
        assert _job(client, h, c, billing_mode="incluso", title=f"Reel {i}").status_code == 200
    r = _job(client, h, c, billing_mode="incluso", title="Reel 5")
    assert r.status_code == 409
    d = r.json()["detail"]
    assert d["code"] == "credits_exhausted" and d["used"] == 4 and d["limit"] == 4
    assert len(_posts(client, h, c)) == 4  # niente creato
    # Stessa richiesta come lavoro extra: accettata, crediti invariati, pagamento creato.
    r = _job(client, h, c, billing_mode="extra", price=40, title="Reel 5")
    assert r.status_code == 200, r.text
    assert _usage(client, h, c)["used"] == 4 and len(_posts(client, h, c)) == 5
    assert [p["amount"] for p in _payments(client, h, r.json()["id"])] == [40]
    # Il vecchio controllo crediti vede lo stesso conteggio.
    chk = client.get(f"/api/clients/{c['id']}/credits?content_type=reel", headers=h).json()
    assert chk["used"] == 4 and chk["remaining"] == 0


def test_included_requires_type_in_package(client, admin_headers):
    h = admin_headers
    c = _client(client, h)
    r = _job(client, h, c, billing_mode="incluso", category="post")
    assert r.status_code == 422 and r.json()["detail"]["code"] == "not_in_package"
    neutral = _client(client, h, package=None, name="Neutro")
    r = _job(client, h, neutral, billing_mode="incluso")
    assert r.status_code == 422
    # Senza fatturazione indicata: extra se il pacchetto non lo prevede (serve il prezzo).
    assert _job(client, h, neutral).json()["detail"]["code"] == "price_required"


def test_switch_included_extra_and_back(client, admin_headers):
    h = admin_headers
    c = _client(client, h)
    j = _job(client, h, c, billing_mode="incluso").json()
    r = client.put(f"/api/jobs/{j['id']}", headers=h, json={"billing_mode": "extra", "price": 60})
    assert r.status_code == 200, r.text
    assert r.json()["billing_mode"] == "extra" and r.json()["price"] == 60
    assert [p["amount"] for p in _payments(client, h, j["id"])] == [60]
    assert _usage(client, h, c)["used"] == 0
    r = client.put(f"/api/jobs/{j['id']}", headers=h, json={"billing_mode": "incluso"})
    assert r.status_code == 200, r.text
    assert r.json()["price"] == 0 and _payments(client, h, j["id"]) == []
    assert _usage(client, h, c)["used"] == 1
    # Il pagamento tolto è nel cestino, non cancellato.
    trash = client.get("/api/trash", headers=h).json()["items"]
    assert any(item["batch"].startswith("payment-") for item in trash)
    # Verso incluso con crediti esauriti: 409 e nulla cambia.
    for i in range(3):
        _job(client, h, c, billing_mode="incluso", title=f"Altro {i}")
    j2 = _job(client, h, c, billing_mode="extra", price=30, title="Extra").json()
    r = client.put(f"/api/jobs/{j2['id']}", headers=h, json={"billing_mode": "incluso"})
    assert r.status_code == 409 and r.json()["detail"]["code"] == "credits_exhausted"
    assert [p["amount"] for p in _payments(client, h, j2["id"])] == [30]
    # Modificare un lavoro incluso senza cambiarne la fatturazione non ricontrolla i crediti.
    r = client.put(f"/api/jobs/{j['id']}", headers=h, json={"title": "Reel rinominato"})
    assert r.status_code == 200 and r.json()["title"] == "Reel rinominato"


def test_move_publish_keeps_post_task_and_due_consistent(client, admin_headers):
    h = admin_headers
    c = _client(client, h)
    due = DAY - timedelta(days=1)
    j = _job(client, h, c, billing_mode="extra", price=40, due_date=due.isoformat()).json()
    new_at = f"{(DAY + timedelta(days=3)).isoformat()}T15:30:00"
    r = client.put(f"/api/jobs/{j['id']}", headers=h, json={"publish_at": new_at})
    assert r.status_code == 200, r.text
    out = r.json()
    # La scadenza si sposta degli stessi giorni (era il giorno prima dell'uscita, lo resta).
    assert out["publish_at"] == new_at and out["due_date"] == (due + timedelta(days=3)).isoformat()
    post = _posts(client, h, c)[0]
    assert post["scheduled_at"] == new_at and post["due_date"] == out["due_date"]
    assert _payments(client, h, j["id"])[0]["due_date"] == out["due_date"]
    # Scadenza indicata esplicitamente: resta quella.
    r = client.put(f"/api/jobs/{j['id']}", headers=h, json={"due_date": DAY.isoformat()})
    assert r.json()["due_date"] == DAY.isoformat() and r.json()["publish_at"] == new_at
    # Trascinamento nel calendario (vecchia route): stessa regola.
    r = client.post(f"/api/posts/{j['post_id']}/move", headers=h, json={"date": (DAY + timedelta(days=5)).isoformat()})
    assert r.status_code == 200
    t = client.get(f"/api/jobs/{j['id']}", headers=h).json()
    assert t["publish_at"].startswith((DAY + timedelta(days=5)).isoformat())
    assert t["due_date"] == (DAY + timedelta(days=2)).isoformat()


def test_remove_and_add_publish_date(client, admin_headers):
    h = admin_headers
    c = _client(client, h)
    j = _job(client, h, c, billing_mode="incluso").json()
    r = client.put(f"/api/jobs/{j['id']}", headers=h, json={"publish_at": None})
    assert r.status_code == 200, r.text
    assert r.json()["post_id"] is None and r.json()["due_date"] == DAY.isoformat()
    assert _posts(client, h, c) == []
    # Il lavoro resta in bacheca e continua a contare il credito (una volta sola).
    assert any(t["id"] == j["id"] for t in client.get("/api/tasks", headers=h).json())
    assert _usage(client, h, c)["used"] == 1
    r = client.put(f"/api/jobs/{j['id']}", headers=h, json={"publish_at": AT})
    assert r.status_code == 200 and r.json()["post_id"]
    assert len(_posts(client, h, c)) == 1 and _usage(client, h, c)["used"] == 1


def test_job_without_publish_date_is_only_a_task(client, admin_headers):
    h = admin_headers
    c = _client(client, h)
    r = client.post("/api/jobs", headers=h, json={"client_id": c["id"], "category": "altro", "title": "Logo",
                                                 "due_date": DAY.isoformat(), "billing_mode": "extra", "price": 80})
    assert r.status_code == 200, r.text
    assert r.json()["post_id"] is None and _posts(client, h, c) == []
    # Un tipo che non va nel calendario non accetta la data di pubblicazione.
    r = _job(client, h, c, category="altro", billing_mode="gratuito")
    assert r.status_code == 422


def test_delete_job_moves_everything_to_trash(client, admin_headers):
    h = admin_headers
    c = _client(client, h)
    j = _job(client, h, c, billing_mode="extra", price=40).json()
    pay = _payments(client, h, j["id"])[0]
    assert client.delete(f"/api/jobs/{j['id']}", headers=h).status_code == 200
    assert _posts(client, h, c) == [] and _payments(client, h, j["id"]) == []
    assert all(t["id"] != j["id"] for t in client.get("/api/tasks", headers=h).json())
    # Tutto nello stesso gruppo del cestino: si ripristina insieme.
    trash = client.get("/api/trash", headers=h).json()["items"]
    assert len(trash) == 1 and trash[0]["linked_count"] == 2  # contenuto + pagamento non incassato
    batch = trash[0]["batch"]
    r = client.post(f"/api/trash/{batch}/restore", headers=h)
    assert r.status_code == 200, r.text
    assert len(_posts(client, h, c)) == 1 and [p["id"] for p in _payments(client, h, j["id"])] == [pay["id"]]


def test_delete_job_keeps_paid_payments(client, admin_headers):
    h = admin_headers
    c = _client(client, h)
    j = _job(client, h, c, billing_mode="extra", price=40).json()
    pay = _payments(client, h, j["id"])[0]
    client.post(f"/api/payments/{pay['id']}/mark-paid", headers=h, json={})
    client.delete(f"/api/jobs/{j['id']}", headers=h)
    paid = [p for p in client.get("/api/payments", headers=h).json() if p["id"] == pay["id"]]
    assert len(paid) == 1 and paid[0]["status"] == "saldato"


def test_employee_cannot_schedule_calendar_content(client, admin_headers, employee_headers):
    c = _client(client, admin_headers)
    assert _job(client, employee_headers, c, billing_mode="incluso").status_code == 403
    r = client.post("/api/jobs", headers=employee_headers, json={
        "client_id": c["id"], "category": "grafica", "title": "Grafica", "billing_mode": "incluso"})
    assert r.status_code == 200, r.text


def test_old_routes_share_the_same_credit_count(client, admin_headers):
    h = admin_headers
    c = _client(client, h)
    # Vecchio calendario: contenuto + task automatico = 1 credito.
    p = client.post("/api/posts", headers=h, json={"client_id": c["id"], "title": "Vecchio", "content_type": "reel",
                                                   "scheduled_at": AT}).json()
    assert p["billing_mode"] == "incluso" and p["task_id"]
    # Vecchia bacheca: task incluso = 1 credito.
    t = client.post("/api/tasks", headers=h, json={"title": "Montaggio", "client_id": c["id"],
                                                   "category_service": "reel"}).json()
    assert t["subscription_included"] is True and t["billing_mode"] == "incluso"
    # Nuovo endpoint: extra = 0 crediti.
    _job(client, h, c, billing_mode="extra", price=10)
    assert _usage(client, h, c)["used"] == 2
    _job(client, h, c, billing_mode="incluso")
    _job(client, h, c, billing_mode="incluso", title="Quarto")
    # Esauriti: il vecchio calendario risponde 409 come prima e "force" inserisce comunque.
    r = client.post("/api/posts", headers=h, json={"client_id": c["id"], "title": "Oltre", "content_type": "reel",
                                                   "scheduled_at": AT})
    assert r.status_code == 409 and r.json()["detail"]["code"] == "credits_exhausted"
    r = client.post("/api/posts?force=true", headers=h, json={"client_id": c["id"], "title": "Oltre",
                                                              "content_type": "reel", "scheduled_at": AT})
    assert r.status_code == 200 and _usage(client, h, c)["over"] == 1
    # Vecchia bacheca senza crediti: lavoro extra con prezzo.
    t = client.post("/api/tasks", headers=h, json={"title": "Montaggio extra", "client_id": c["id"],
                                                   "category_service": "reel", "list_price": 70}).json()
    assert t["billing_mode"] == "extra" and [x["amount"] for x in _payments(client, h, t["id"])] == [70]


def test_old_task_update_switches_billing(client, admin_headers):
    h = admin_headers
    c = _client(client, h, package=None, name="Senza pacchetto")
    t = client.post("/api/tasks", headers=h, json={"title": "Video", "client_id": c["id"], "category_service": "altro",
                                                   "list_price": 100}).json()
    assert t["billing_mode"] == "extra"
    r = client.put(f"/api/tasks/{t['id']}", headers=h, json={"billing_mode": "gratuito"})
    assert r.status_code == 200 and r.json()["billing_mode"] == "gratuito" and r.json()["price"] == 0
    assert _payments(client, h, t["id"]) == []
    r = client.put(f"/api/tasks/{t['id']}", headers=h, json={"list_price": 120})
    assert r.json()["billing_mode"] == "extra" and [x["amount"] for x in _payments(client, h, t["id"])] == [120]


def test_old_post_edit_keeps_extra_billing(client, admin_headers):
    """Modificare dal vecchio calendario un contenuto "extra" non lo trasforma in incluso."""
    h = admin_headers
    c = _client(client, h)
    j = _job(client, h, c, billing_mode="extra", price=40).json()
    r = client.put(f"/api/posts/{j['post_id']}", headers=h, json={
        "client_id": c["id"], "title": "Rinominato", "content_type": "reel", "scheduled_at": AT})
    assert r.status_code == 200, r.text
    assert r.json()["billing_mode"] == "extra" and r.json()["price"] == 40
    assert [p["amount"] for p in _payments(client, h, j["id"])] == [40]


def test_job_from_legacy_post_without_task(client, admin_headers, db_session):
    from models import Post
    h = admin_headers
    c = _client(client, h)
    db_session.add(Post(client_id=c["id"], title="Senza task", content_type="reel", scheduled_at=datetime.fromisoformat(AT),
                        cycle_number=1))
    db_session.commit()
    assert _usage(client, h, c)["used"] == 1  # contava già prima
    post = _posts(client, h, c)[0]
    assert post["task_id"] is None
    r = client.post(f"/api/jobs/from-post/{post['id']}", headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["post_id"] == post["id"] and r.json()["billing_mode"] == "incluso"
    assert _usage(client, h, c)["used"] == 1


def test_calendar_due_dates_include_completed(client, admin_headers):
    h = admin_headers
    c = _client(client, h)
    j = client.post("/api/jobs", headers=h, json={"client_id": c["id"], "category": "grafica", "title": "Grafica",
                                                 "due_date": DAY.isoformat(), "billing_mode": "incluso"}).json()
    client.post(f"/api/tasks/{j['id']}/complete", headers=h, json={"client_revenue": 0, "worker_expense": 0})
    rows = client.get(f"/api/tasks?due_from={DAY.isoformat()}&due_to={DAY.isoformat()}", headers=h).json()
    assert [(r["id"], r["status"]) for r in rows] == [(j["id"], "completato")]
    # Un lavoro completato conta ancora il credito (consegnato).
    u = _usage(client, h, c, "grafica")
    assert u["used"] == 1 and u["delivered"] == 1


def test_migration_017_billing_mode(tmp_path, monkeypatch):
    monkeypatch.setenv("BACKUP_DIR", str(tmp_path / "bk"))
    db = old_db(tmp_path)
    conn = sqlite3.connect(db)
    conn.execute("INSERT INTO posts(id,client_id,title,content_type,scheduled_at) VALUES (1,1,'p','reel','2026-01-01')")
    rows = [(1, 1, None, 0), (2, 0, 1, 0), (3, 0, None, 150), (4, 0, None, 0)]
    for tid, inc, post_id, price in rows:
        conn.execute("INSERT INTO tasks(id,title,activity_type,subscription_included,post_id,price_charged_to_client) "
                     "VALUES (?,?,?,?,?,?)", (tid, f"t{tid}", "SINGLE_JOB", inc, post_id, price))
    conn.commit()
    conn.close()
    migrator.run_migrations(db)
    conn = sqlite3.connect(db)
    got = conn.execute("SELECT id, billing_mode, subscription_included, price_charged_to_client FROM tasks ORDER BY id").fetchall()
    conn.close()
    assert got == [(1, "incluso", 1, 0), (2, "incluso", 0, 0), (3, "extra", 0, 150), (4, "gratuito", 0, 0)]
