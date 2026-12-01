import calendar
from datetime import date, timedelta
from sqlalchemy import and_, or_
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


BILLING_MODES = ("incluso", "extra", "gratuito")


def billing_mode_of(task) -> str | None:
    """Fatturazione del lavoro. I task senza ``billing_mode`` (creati prima della migrazione 017) la ricavano
    con la stessa regola della migrazione."""
    if task is None:
        return None
    if task.billing_mode:
        return task.billing_mode
    if task.subscription_included or task.post_id:
        return "incluso"
    return "extra" if (task.price_charged_to_client or 0) > 0 else "gratuito"


def _included_jobs(db, client: Client, content_type=None, exclude_task_id=None, exclude_post_id=None):
    """Lavori "incluso" del ciclo corrente del cliente, come coppie (tipo, consegnato).

    Regola unica dei crediti, senza doppioni tra un contenuto e il suo task:
    - un contenuto del calendario conta se il suo task è "incluso" (o se non ha task: dati precedenti);
    - un task senza contenuto conta se è "incluso" ed è del ciclo corrente.
    I lavori "extra" e "gratuito" non scalano crediti.
    """
    cycle = client.cycle_number or 1
    posts_q = db.query(Post).filter(Post.client_id == client.id, Post.cycle_number == cycle)
    if content_type:
        posts_q = posts_q.filter(Post.content_type == content_type)
    posts = posts_q.all()
    linked = {}
    if posts:
        for t in db.query(Task).filter(Task.post_id.in_([p.id for p in posts])).all():
            linked.setdefault(t.post_id, t)
    out = []
    for p in posts:
        t = linked.get(p.id)
        if p.id == exclude_post_id or (t is not None and t.id == exclude_task_id):
            continue
        if t is None or billing_mode_of(t) == "incluso":
            out.append((p.content_type, p.status == "consegnato"))
    tasks_q = db.query(Task).filter(
        Task.client_id == client.id, Task.cycle_number == cycle, Task.post_id.is_(None),
        or_(Task.billing_mode == "incluso", and_(Task.billing_mode.is_(None), Task.subscription_included.is_(True))))
    if content_type:
        tasks_q = tasks_q.filter(Task.category_service == content_type)
    for t in tasks_q.all():
        if t.id != exclude_task_id:
            out.append((t.category_service, t.status == "completato"))
    return out


def client_usage(db, client: Client):
    pkg = package_for(client)
    if not pkg:
        return None
    jobs = _included_jobs(db, client)
    limits = pkg["limits"]
    types = [t for t in CUSTOM_TYPES if t in limits and (client.package != "personalizzato" or limits[t] > 0)]
    out = []
    for t in types:
        used = sum(1 for ct, _ in jobs if ct == t)
        out.append({
            "type": t, "label": CONTENT_TYPES[t], "limit": limits[t], "used": used,
            "delivered": sum(1 for ct, done in jobs if ct == t and done),
            "remaining": max(limits[t] - used, 0), "over": max(used - limits[t], 0),
        })
    return out


def included_allowed(client: Client | None, content_type: str | None) -> bool:
    """Il tipo di lavoro può essere "incluso" solo se il pacchetto del cliente lo prevede (limite > 0)."""
    pkg = package_for(client) if client else None
    return bool(pkg and content_type in pkg["limits"] and (pkg["limits"][content_type] or 0) > 0)


def credit_check(db, client: Client, content_type: str, exclude_post_id=None, exclude_task_id=None):
    """Crediti del tipo indicato nel ciclo corrente (None se il pacchetto non lo prevede)."""
    pkg = package_for(client)
    if not pkg or content_type not in pkg["limits"]:
        return None
    limit = pkg["limits"][content_type]
    used = len(_included_jobs(db, client, content_type, exclude_task_id=exclude_task_id,
                              exclude_post_id=exclude_post_id))
    return {"limit": limit, "used": used, "remaining": limit - used}


def task_credit_check(db, client: Client, category_service: str, exclude_task_id=None):
    return credit_check(db, client, category_service, exclude_task_id=exclude_task_id)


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
    """Un lavoro è "in abbonamento" se la sua fatturazione è "incluso" (vedi ``billing_mode_of``).

    Per i task precedenti alla migrazione 017 vale la regola di prima: incluso nel pacchetto o collegato a un
    contenuto del calendario."""
    return billing_mode_of(task) == "incluso"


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
    d["billing_mode"] = billing_mode_of(t)
    d["price"] = t.price_charged_to_client
    d["task_id"] = t.id
    return d


def sync_task_for_post(db, post: Post, client_name: str):
    title = f"{TASK_PREFIX[post.content_type]} - {client_name}"
    task = db.query(Task).filter_by(post_id=post.id).first()
    if not task:
        delivered = post.status == "consegnato"
        task = Task(
            title=title, description=post.title, client_id=post.client_id, post_id=post.id,
            due_date=post.scheduled_at.date(), auto_generated=True, priority="media",
            status="completato" if delivered else "da_fare", completed_at=utcnow() if delivered else None,
            category_service=post.content_type, cycle_number=post.cycle_number, billing_mode="incluso",
        )
        db.add(task)
    else:
        task.title, task.client_id, task.due_date = title, post.client_id, post.scheduled_at.date()
    return task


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
