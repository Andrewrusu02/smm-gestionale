"""Regola unica "in abbonamento": task incluso nel pacchetto o collegato a un contenuto del calendario."""
from datetime import date


def _setup(client, h):
    c = client.post("/api/clients", headers=h, json={"name": "Cliente Pacchetto", "package": "standard"}).json()
    post = client.post("/api/posts", headers=h, json={
        "client_id": c["id"], "title": "Reel lancio", "content_type": "reel",
        "scheduled_at": f"{date.today().isoformat()}T10:00:00"}).json()
    tasks = client.get("/api/tasks", headers=h).json()
    from_calendar = next(t for t in tasks if t["post_id"] == post["id"])
    included = client.post("/api/tasks", headers=h, json={
        "title": "Grafica inclusa", "client_id": c["id"], "category_service": "grafica"}).json()
    assert included["subscription_included"] is True
    extra = client.post("/api/tasks", headers=h, json={
        "title": "Video extra", "client_id": c["id"], "category_service": "altro", "list_price": 150}).json()
    for t, revenue in ((from_calendar, 0), (included, 0), (extra, 150)):
        r = client.post(f"/api/tasks/{t['id']}/complete", headers=h, json={"client_revenue": revenue, "worker_expense": 20})
        assert r.status_code == 200, r.text
    return c


def test_billing_group_and_counts(client, admin_headers):
    _setup(client, admin_headers)
    today = date.today()
    report = client.get(f"/api/reports/jobs?year={today.year}&month={today.month}", headers=admin_headers).json()
    groups = sorted(r["billing_group"] for r in report["rows"])
    assert groups == ["single_job", "subscription", "subscription"]
    assert report["counts"] == {"subscription_jobs": 2, "single_jobs": 1}

    monthly = client.get(f"/api/reports/monthly?year={today.year}&month={today.month}", headers=admin_headers).json()
    assert (monthly["subscription_jobs"], monthly["single_jobs"]) == (2, 1)
    assert monthly["single_job_revenue"] == 150 and monthly["subscription_revenue"] == 0

    dash = client.get("/api/dashboard", headers=admin_headers).json()
    cur = dash["series"][-1]
    assert (cur["n_lavori_abbonamento"], cur["n_lavori_singoli"]) == (2, 1)
    assert cur["lavori_singoli"] == 150


def test_active_clients_same_rule_as_clients_page(client, admin_headers):
    h = admin_headers
    client.post("/api/clients", headers=h, json={"name": "Con pacchetto", "package": "silver"})
    idle = client.post("/api/clients", headers=h, json={"name": "Fermo"}).json()
    owing = client.post("/api/clients", headers=h, json={"name": "Deve pagare"}).json()
    client.post("/api/payments", headers=h, json={"client_id": owing["id"], "amount": 80, "due_date": date.today().isoformat()})
    off = client.post("/api/clients", headers=h, json={"name": "Disattivato", "package": "standard", "active": False}).json()
    clients = {c["name"]: c["is_active"] for c in client.get("/api/clients", headers=h).json()}
    assert clients == {"Con pacchetto": True, "Fermo": False, "Deve pagare": True, "Disattivato": False}
    assert client.get("/api/dashboard", headers=h).json()["kpi"]["clienti_attivi"] == 2
    assert idle and off


def test_team_margin_excludes_subscription_work(client, admin_headers, admin):
    _setup(client, admin_headers)  # 2 lavori in abbonamento (entrata 0, compenso 20) + 1 extra (150 / 20)
    me = next(u for u in client.get("/api/users", headers=admin_headers).json() if u["id"] == admin.id)
    assert me["month_jobs"] == 3 and me["month_cost"] == 60
    assert me["month_subscription_jobs"] == 2
    assert me["month_margin"] == 130  # solo il lavoro extra: 150 − 20


def test_payments_order_late_first_then_pending_by_due_date(client, admin_headers):
    from datetime import timedelta
    h = admin_headers
    c = client.post("/api/clients", headers=h, json={"name": "Ordine"}).json()
    today = date.today()

    def pay(days, amount):
        return client.post("/api/payments", headers=h, json={
            "client_id": c["id"], "amount": amount, "due_date": (today + timedelta(days=days)).isoformat()}).json()["id"]

    soon, late_new, later, late_old = pay(3, 1), pay(-2, 2), pay(20, 3), pay(-40, 4)
    done = pay(-10, 5)
    client.post(f"/api/payments/{done}/mark-paid", headers=h, json={})
    ids = [p["id"] for p in client.get("/api/payments", headers=h).json()]
    assert ids == [late_old, late_new, soon, later, done]


def test_dashboard_month_kpis_and_profitability(client, admin_headers):
    h = admin_headers
    c = _setup(client, h)  # canone Standard 300 € + lavoro extra 150 €, compensi 3 × 20 €
    dash = client.get("/api/dashboard", headers=h).json()
    k, cur = dash["kpi"], dash["series"][-1]
    assert cur["abbonamenti"] == 300 and cur["lavori_singoli"] == 150 and k["fatturato_mese"] == 450
    assert k["costi_mese"] == 60 and k["utile_reale_mese"] == 390
    # La rata dell'abbonamento scade nel mese; quella del lavoro extra senza scadenza è a +30 giorni, quindi conta
    # solo se +30 giorni cade ancora nello stesso mese (es. il 1° di un mese di 31 giorni).
    from datetime import timedelta
    extra_due = date.today() + timedelta(days=30)
    same_month = (extra_due.year, extra_due.month) == (date.today().year, date.today().month)
    assert k["da_incassare"] == 300 + (150 if same_month else 0) and k["da_incassare_ritardo"] == 0
    row = next(r for r in dash["client_profitability"] if r["client_id"] == c["id"])
    assert (row["canone"], row["extra"], row["compensi"], row["margine"]) == (300, 150, 60, 390)
    life = client.get("/api/reports/lifetime", headers=h).json()
    assert life["entrate_lavori"] == 150 and life["spese_totali"] == 60 and life["canoni"] == 300
    overdue = client.get("/api/payments", headers=h).json()[0]
    assert "client_phone" in overdue and "client_email" in overdue


def test_client_table_columns(client, admin_headers):
    c = _setup(client, admin_headers)
    row = next(x for x in client.get("/api/clients", headers=admin_headers).json() if x["id"] == c["id"])
    assert row["last_work_date"] == date.today().isoformat()
    assert row["overdue_amount"] == 0
    # Standard: 4 reel + 2 sessioni + 4 caroselli + 5 grafiche = 15, usati 1 reel e 1 grafica.
    assert row["credits_remaining"] == 13


def test_client_color_auto_and_editable(client, admin_headers):
    h = admin_headers
    c = client.post("/api/clients", headers=h, json={"name": "Colorato"}).json()
    assert c["color"] is None and c["display_color"].startswith("#")
    assert client.put(f"/api/clients/{c['id']}", headers=h, json={"name": "Colorato", "color": "#12ab34"}).json()["display_color"] == "#12ab34"
    # Un PUT senza colore non lo azzera.
    assert client.put(f"/api/clients/{c['id']}", headers=h, json={"name": "Colorato 2"}).json()["color"] == "#12ab34"
    assert client.put(f"/api/clients/{c['id']}", headers=h, json={"name": "X", "color": "rosso"}).status_code == 422
    basic = next(x for x in client.get("/api/clients/basic", headers=h).json() if x["id"] == c["id"])
    assert basic["color"] == "#12ab34"
    post = client.post("/api/posts", headers=h, json={"client_id": c["id"], "title": "P", "content_type": "post",
                                                      "scheduled_at": f"{date.today().isoformat()}T09:00:00"}).json()
    assert post["client_color"] == "#12ab34"
