import calendar
from datetime import date, timedelta
from sqlalchemy import func
from models import Client, Payment, Post, Task, utcnow

PACKAGES = {
    "standard": {"name": "Standard", "price": 300, "limits": {"reel": 4, "sessione": 2, "carosello": 4, "grafica": 5}},
    "silver": {"name": "Silver", "price": 400, "limits": {"reel": 6, "sessione": 2, "carosello": 4, "grafica": 5}},
    "premium": {"name": "Premium", "price": 600, "limits": {"reel": 8, "sessione": 3, "carosello": 5, "grafica": 10}},
}
CONTENT_TYPES = {
    "reel": "Reel", "storia": "Storie", "carosello": "Carosello",
    "grafica": "Grafica", "post": "Post", "sessione": "Sessione di registrazione",
}
TASK_PREFIX = {
    "reel": "Montaggio Reel", "storia": "Creazione Storie", "carosello": "Creazione Carosello",
    "grafica": "Creazione Grafica", "post": "Preparazione Post", "sessione": "Sessione di registrazione",
}
LIMIT_TYPES = ["reel", "sessione", "carosello", "grafica"]
CUSTOM_TYPES = ["reel", "sessione", "carosello", "grafica", "storia"]
PACKAGE_KEYS = [*PACKAGES.keys(), "personalizzato"]


def package_for(client):
    if not client.package:
        return None
    if client.package == "personalizzato":
        return {"name": "Personalizzato", "price": client.custom_price or 0,
                "limits": {t: getattr(client, f"custom_{t}") or 0 for t in CUSTOM_TYPES}}
    return PACKAGES.get(client.package)


def period_of(d: date) -> str:
    return f"{d.year:04d}-{d.month:02d}"


def month_bounds(period: str):
    y, m = map(int, period.split("-"))
    return date(y, m, 1), date(y, m, calendar.monthrange(y, m)[1])


def shift_period(period: str, delta: int) -> str:
    y, m = map(int, period.split("-"))
    idx = y * 12 + (m - 1) + delta
    return f"{idx // 12:04d}-{idx % 12 + 1:02d}"


CREDITS_EXHAUSTED_MSG = "Attenzione: questo cliente ha esaurito i crediti per questo contenuto"


def create_cycle_payment(db, client: Client, cycle: int, reference: date | None = None):
    pkg = package_for(client)
    if not pkg:
        return
    period, due_date = subscription_period_and_due_date(client, reference)
    db.add(Payment(
        client_id=client.id,
        kind="abbonamento",
        period=period,
        amount=pkg["price"],
        description=f"Pacchetto {pkg['name']} - ciclo {cycle}",
        due_date=due_date,
        status="in_attesa",
    ))


def subscription_period_and_due_date(client: Client, reference: date | None = None):
    reference = reference or date.today()
    start = client.start_date or reference
    cycle = start if start > reference else reference
    period = period_of(cycle)
    due_date = date(cycle.year, cycle.month, calendar.monthrange(cycle.year, cycle.month)[1])
    return period, due_date


def ensure_subscription_payment(db, client: Client, cycle: int | None = None):
    pkg = package_for(client)
    if not pkg:
        return None
    period, due_date = subscription_period_and_due_date(client)
    payment = db.query(Payment).filter(
        Payment.client_id == client.id,
        Payment.kind == "abbonamento",
        Payment.period == period,
    ).order_by(Payment.id.desc()).first()
    if payment:
        if payment.paid_date is None:
            payment.amount = pkg["price"]
            payment.due_date = due_date
            payment.description = payment.description or f"Pacchetto {pkg['name']} - ciclo {cycle or client.cycle_number or 1}"
        return payment
    payment = Payment(
        client_id=client.id,
        kind="abbonamento",
        period=period,
        amount=pkg["price"],
        description=f"Pacchetto {pkg['name']} - ciclo {cycle or client.cycle_number or 1}",
        due_date=due_date,
        status="in_attesa",
    )
    db.add(payment)
    return payment


def backfill_cycles(db):
    db.query(Client).filter(Client.cycle_number.is_(None)).update({"cycle_number": 1}, synchronize_session=False)
    db.query(Post).filter(Post.cycle_number.is_(None)).update({"cycle_number": 1}, synchronize_session=False)
    db.commit()


def refresh_payment_statuses(db):
    today = date.today()
    # Subscription deadlines are derived from the current client start date.
    # This also repairs old records when an existing subscription is moved.
    for payment in db.query(Payment).filter(Payment.kind == "abbonamento", Payment.paid_date.is_(None)).all():
        client = payment.client
        if client and client.start_date and payment.period:
            year, month = map(int, payment.period.split("-"))
            payment.due_date = date(year, month, calendar.monthrange(year, month)[1])
    # I pagamenti già saldati non devono mai tornare "in ritardo", anche se manca la data di pagamento.
    db.query(Payment).filter(Payment.paid_date.is_(None), Payment.due_date < today,
                             Payment.status.notin_(["in_ritardo", "saldato"])) \
        .update({"status": "in_ritardo"}, synchronize_session=False)
    db.query(Payment).filter(Payment.paid_date.is_(None), Payment.due_date >= today, Payment.status == "in_ritardo") \
        .update({"status": "in_attesa"}, synchronize_session=False)
    db.commit()


def client_usage(db, client: Client):
    pkg = package_for(client)
    if not pkg:
        return None
    rows = db.query(Post.content_type, Post.status, func.count(Post.id)) \
        .filter(Post.client_id == client.id, Post.cycle_number == (client.cycle_number or 1)) \
        .group_by(Post.content_type, Post.status).all()
    task_rows = db.query(Task.category_service, Task.status, func.count(Task.id)) \
        .filter(Task.client_id == client.id, Task.cycle_number == (client.cycle_number or 1),
                Task.subscription_included.is_(True)) \
        .group_by(Task.category_service, Task.status).all()
    limits = pkg["limits"]
    types = [t for t in CUSTOM_TYPES if t in limits and (client.package != "personalizzato" or limits[t] > 0)]
    out = []
    for t in types:
        used = sum(n for ct, _, n in rows if ct == t) + sum(n for ct, _, n in task_rows if ct == t)
        out.append({
            "type": t, "label": CONTENT_TYPES[t], "limit": limits[t], "used": used,
            "delivered": sum(n for ct, st, n in rows if ct == t and st == "consegnato")
            + sum(n for ct, st, n in task_rows if ct == t and st == "completato"),
            "remaining": max(limits[t] - used, 0), "over": max(used - limits[t], 0),
        })
    return out


def task_credit_check(db, client: Client, category_service: str):
    pkg = package_for(client)
    if not pkg or category_service not in pkg["limits"]:
        return None
    post_used = db.query(func.count(Post.id)).filter(
        Post.client_id == client.id,
        Post.content_type == category_service,
        Post.cycle_number == (client.cycle_number or 1),
    ).scalar() or 0
    task_used = db.query(func.count(Task.id)).filter(
        Task.client_id == client.id,
        Task.cycle_number == (client.cycle_number or 1),
        Task.category_service == category_service,
        Task.subscription_included.is_(True),
    ).scalar() or 0
    limit = pkg["limits"][category_service]
    return {"limit": limit, "used": post_used + task_used, "remaining": limit - post_used - task_used}


def credit_check(db, client: Client, content_type: str, exclude_post_id=None):
    pkg = package_for(client)
    if not pkg or content_type not in pkg["limits"]:
        return None
    q = db.query(Post).filter(Post.client_id == client.id, Post.content_type == content_type,
                              Post.cycle_number == (client.cycle_number or 1))
    if exclude_post_id:
        q = q.filter(Post.id != exclude_post_id)
    # Stesso conteggio di client_usage: anche i task "inclusi nell'abbonamento" consumano crediti.
    task_used = db.query(func.count(Task.id)).filter(
        Task.client_id == client.id,
        Task.cycle_number == (client.cycle_number or 1),
        Task.category_service == content_type,
        Task.subscription_included.is_(True),
    ).scalar() or 0
    limit = pkg["limits"][content_type]
    used = q.count() + task_used
    return {"limit": limit, "used": used, "remaining": limit - used}


# Colori del calendario: tonalità medie leggibili sia col tema chiaro sia con quello scuro.
CLIENT_COLORS = ["#6366F1", "#10B981", "#F43F5E", "#F59E0B", "#0EA5E9", "#8B5CF6",
                 "#14B8A6", "#EC4899", "#84CC16", "#F97316", "#3B82F6", "#A855F7"]


def client_color(client) -> str | None:
    """Colore scelto nella scheda cliente oppure, se vuoto, uno fisso ricavato dall'id."""
    if not client:
        return None
    return client.color or CLIENT_COLORS[(client.id or 0) % len(CLIENT_COLORS)]


def client_balance(client: Client) -> float:
    """Importo ancora da incassare dal cliente (tutti i pagamenti non saldati)."""
    return round(sum(p.amount or 0 for p in client.payments if p.status != "saldato"), 2)


def is_active_client(client: Client) -> bool:
    """Regola unica di "cliente attivo" (pagina Clienti, dashboard, report).

    Attivo = non disattivato e con un abbonamento, task aperti o importi da incassare.
    """
    if not client.active:
        return False
    return bool(package_for(client)) or any(t.status != "completato" for t in client.tasks)         or client_balance(client) != 0


def is_subscription_task(task) -> bool:
    """Un lavoro è "in abbonamento" se incluso nel pacchetto o collegato a un contenuto del calendario."""
    return bool(task and (task.subscription_included or task.post_id))


def is_subscription_work(log) -> bool:
    """Regola unica per i lavori registrati (resoconti, dashboard, report, compensi).

    In abbonamento se il task è incluso nel pacchetto o viene dal calendario (post_id), oppure se il
    lavoro è legato a un contratto di tipo SUBSCRIPTION (dati delle versioni precedenti).
    """
    if is_subscription_task(getattr(log, "task", None)):
        return True
    contract = getattr(log, "contract", None)
    return bool(contract and contract.type == "SUBSCRIPTION")


def billing_group(log) -> str:
    return "subscription" if is_subscription_work(log) else "single_job"


def task_dict(t: Task) -> dict:
    """Colonne del task più ``assignee_id`` (alias di ``assigned_to_id`` usato dal frontend)."""
    d = t.to_dict()
    d["assignee_id"] = t.assigned_to_id
    return d


def sync_task_for_post(db, post: Post, client_name: str):
    title = f"{TASK_PREFIX[post.content_type]} - {client_name}"
    task = db.query(Task).filter_by(post_id=post.id).first()
    if not task:
        db.add(Task(
            title=title, description=post.title, client_id=post.client_id, post_id=post.id,
            due_date=post.scheduled_at.date(), auto_generated=True, status="da_fare", priority="media",
        ))
    else:
        task.title, task.client_id, task.due_date = title, post.client_id, post.scheduled_at.date()


def apply_task_status(task: Task, new_status: str):
    if new_status == task.status:
        return
    if new_status == "completato":
        task.completed_at = utcnow()
        if task.post:
            task.post.status = "consegnato"
    elif task.status == "completato":
        task.completed_at = None
        if task.post:
            task.post.status = "programmato"
    task.status = new_status


def worklog_cost(user, hours, fixed_cost) -> float:
    if fixed_cost is not None:
        return round(fixed_cost, 2)
    return round((hours or 0) * (user.hourly_rate or 0), 2)


def final_price(list_price, discount_type=None, discount_value=0) -> float:
    """Prezzo finale di un lavoro extra: listino meno lo sconto (in % o in €), mai sotto zero."""
    base = float(list_price or 0)
    value = float(discount_value or 0)
    if discount_type == "percent":
        if not 0 <= value <= 100:
            raise ValueError("Lo sconto in percentuale deve essere tra 0 e 100")
        base -= base * value / 100
    elif discount_type == "amount":
        if value < 0 or value > base:
            raise ValueError("Lo sconto in euro non può superare il prezzo di listino")
        base -= value
    return round(max(base, 0), 2)


SUBSCRIPTION_EVENTS = {
    "start": "Attivazione", "renewal": "Rinnovo", "package_change": "Cambio pacchetto",
    "price_change": "Cambio prezzo", "stop": "Fine abbonamento",
}


def record_subscription_event(db, client, event, user=None, from_package=None, from_price=None, from_cycle=None,
                              notes=None, day=None):
    from models import SubscriptionHistory
    pkg = package_for(client)
    db.add(SubscriptionHistory(
        client_id=client.id, event=event, date=day or date.today(),
        from_package=from_package, to_package=client.package if event != "stop" else None,
        from_price=from_price, to_price=(pkg or {}).get("price") if event != "stop" else None,
        from_cycle=from_cycle, to_cycle=client.cycle_number if event != "stop" else None,
        billing_cycle="mensile", notes=notes, source="app", created_by=getattr(user, "id", None),
    ))


def track_subscription_change(db, client, old_package, old_price, user=None):
    """Dopo una modifica del cliente registra attivazione, fine, cambio pacchetto o di prezzo."""
    new_pkg = package_for(client)
    new_price = (new_pkg or {}).get("price")
    if not old_package and client.package:
        record_subscription_event(db, client, "start", user)
    elif old_package and not client.package:
        record_subscription_event(db, client, "stop", user, from_package=old_package, from_price=old_price,
                                  from_cycle=client.cycle_number)
    elif old_package != client.package:
        record_subscription_event(db, client, "package_change", user, from_package=old_package, from_price=old_price,
                                  from_cycle=client.cycle_number)
    elif old_price is not None and new_price is not None and round(old_price, 2) != round(new_price, 2):
        record_subscription_event(db, client, "price_change", user, from_package=old_package, from_price=old_price,
                                  from_cycle=client.cycle_number)


def eur(value) -> str:
    """Importo in formato italiano, uguale al frontend: 1.450,24 €"""
    return f"{value or 0:,.2f}".replace(",", "X").replace(".", ",").replace("X", ".") + " €"


def normalize_hashtags(value) -> str | None:
    """'moda, #Estate  saldi' -> '#moda #Estate #saldi' (senza doppioni, ordine mantenuto)."""
    import re
    seen, out = set(), []
    for raw in re.split(r"[\s,;]+", value or ""):
        tag = raw.strip().lstrip("#")
        tag = re.sub(r"[^\w]", "", tag, flags=re.UNICODE)
        if tag and tag.lower() not in seen:
            seen.add(tag.lower())
            out.append(f"#{tag}")
    return " ".join(out) or None
