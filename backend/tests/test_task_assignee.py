"""I task restituiti al frontend espongono assignee_id (= assigned_to_id) ovunque."""


def _task(client, h, **extra):
    c = client.post("/api/clients", headers=h, json={"name": "Cliente Bacheca"}).json()
    body = {"title": "Video", "client_id": c["id"], "category_service": "altro", "list_price": 100, **extra}
    r = client.post("/api/tasks", headers=h, json=body)
    assert r.status_code == 200, r.text
    return c, r.json()


def test_assignee_id_everywhere(client, admin_headers, admin):
    c, t = _task(client, admin_headers, assignee_id=admin.id)
    assert t["assignee_id"] == admin.id == t["assigned_to_id"]
    listed = client.get("/api/tasks", headers=admin_headers).json()
    assert [x["assignee_id"] for x in listed if x["id"] == t["id"]] == [admin.id]
    assert [x["assignee_id"] for x in client.get("/api/tasks?mine=true", headers=admin_headers).json()] == [admin.id]
    assert client.get("/api/tasks?unassigned=true", headers=admin_headers).json() == []
    detail = client.get(f"/api/clients/{c['id']}", headers=admin_headers).json()
    assert detail["tasks"][0]["assignee_id"] == admin.id
    overview = client.get("/api/me/overview", headers=admin_headers).json()
    assert overview["my_tasks"][0]["assignee_id"] == admin.id


def test_unassigned_task_has_null_assignee(client, admin_headers):
    _, t = _task(client, admin_headers)
    assert "assignee_id" in t and t["assignee_id"] is None


def test_completed_last_days_filter(client, admin_headers):
    _, t = _task(client, admin_headers)
    _, open_task = _task(client, admin_headers, title="Ancora aperto")
    assert client.post(f"/api/tasks/{t['id']}/complete", headers=admin_headers, json={"client_revenue": 100}).status_code == 200
    recent = client.get("/api/tasks?completed_days=7", headers=admin_headers).json()
    assert [x["id"] for x in recent] == [t["id"]]
    assert open_task["id"] in [x["id"] for x in client.get("/api/tasks", headers=admin_headers).json()]
