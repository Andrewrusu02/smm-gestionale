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
