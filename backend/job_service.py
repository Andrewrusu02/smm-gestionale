"""Lavori: logica unica di Calendario e Bacheca.

Un lavoro è sempre un task. Se ha una data di pubblicazione/ripresa ed è di un tipo da calendario ha anche un
contenuto (post) collegato 1:1 tramite ``task.post_id``. La fatturazione (``task.billing_mode``) vale per
entrambi:
- ``incluso``: scala 1 credito del pacchetto (contato una sola volta, vedi ``services._included_jobs``);
- ``extra``: ha un prezzo e un pagamento, non scala crediti;
- ``gratuito``: nessun prezzo e nessun credito.

Le route /jobs, /posts e /tasks usano tutte queste funzioni, così il comportamento è lo stesso ovunque.
Le funzioni non fanno commit: il chiamante fa un solo commit alla fine (transazione unica) e, solo dopo,
aggiorna Google Calendar con le azioni restituite in ``JobResult``.
"""
from dataclasses import dataclass
from datetime import date, datetime, timedelta

from fastapi import HTTPException

from models import Client, Payment, Post, Task, User
from services import (CONTENT_TYPES, CREDITS_EXHAUSTED_MSG, TASK_PREFIX, apply_task_status, billing_mode_of,
                      credit_check, final_price, included_allowed, normalize_hashtags, utcnow)
from trash import soft_delete

CALENDAR_TYPES = tuple(CONTENT_TYPES)  # reel, storia, carosello, grafica, post, sessione
JOB_TYPES = (*CALENDAR_TYPES, "copywriting_script", "altro")
JOB_TYPE_LABELS = {**CONTENT_TYPES, "copywriting_script": "Copywriting / Script", "altro": "Altro"}
PRICE_KEYS = ("price", "price_charged_to_client", "list_price", "discount_type", "discount_value")


@dataclass
class JobResult:
    task: Task
    push_post_id: int | None = None   # contenuto da inviare a Google Calendar dopo il commit
    delete_event_id: str | None = None  # evento Google da eliminare dopo il commit


def naive(dt: datetime) -> datetime:
    return dt.replace(tzinfo=None, second=0, microsecond=0)


def unpaid_payments(t: Task):
    """Rate non incassate di un task: seguono il task (importo, scadenza, cestino). Quelle incassate restano."""
    return [p for p in t.payments if p.status != "saldato" and p.deleted_at is None]


def price_fields(source: dict, out: dict):
    """Listino, sconto e prezzo finale. Senza listino il prezzo indicato è anche il listino."""
    if source.get("list_price") is not None:
        try:
            out["price_charged_to_client"] = final_price(source["list_price"], source.get("discount_type"),
                                                         source.get("discount_value") or 0)
        except ValueError as e:
            raise HTTPException(status_code=422, detail=str(e))
        out["list_price"] = source["list_price"]
        out["discount_type"] = source.get("discount_type") if source.get("discount_value") else None
        out["discount_value"] = (source.get("discount_value") or 0) if out["discount_type"] else 0
    else:
        price = source.get("price_charged_to_client") or 0
        out["list_price"] = price or None
        out["discount_type"], out["discount_value"] = None, 0


def sync_payments(db, t: Task, user=None):
    """Pagamento del lavoro: un lavoro "extra" con prezzo ha una rata non incassata con quell'importo; negli altri
    casi le rate non incassate vanno nel cestino. Le rate già incassate non vengono mai toccate."""
    billable = bool(t.client_id and (t.price_charged_to_client or 0) > 0 and billing_mode_of(t) == "extra")
    unpaid = unpaid_payments(t)
    if billable:
        if unpaid:
            unpaid[0].amount = t.price_charged_to_client
            unpaid[0].description = f"Lavoro: {t.title}"
            for payment in unpaid[1:]:
                soft_delete(db, payment, user)
        else:
            due = t.due_date or date.today() + timedelta(days=30)
            db.add(Payment(client_id=t.client_id, task_id=t.id, kind="single_job",
                           amount=t.price_charged_to_client, description=f"Lavoro: {t.title}",
                           due_date=due, period=(t.due_date or date.today()).strftime("%Y-%m"), status="in_attesa"))
    else:
        for payment in unpaid:
            soft_delete(db, payment, user)


def follow_due_date(t: Task):
    """La scadenza del pagamento segue quella del lavoro finché non è incassato."""
    if not t.due_date:
        return
    for payment in t.payments:
        if payment.status != "saldato" and payment.kind == "single_job" and payment.deleted_at is None:
            payment.due_date = t.due_date
            payment.period = t.due_date.strftime("%Y-%m")


def check_included(db, client, category, *, exclude_task_id=None, exclude_post_id=None, strict=True, force=False):
    """Un lavoro "incluso" deve essere previsto dal pacchetto e avere crediti disponibili."""
    if strict and not included_allowed(client, category):
        label = JOB_TYPE_LABELS.get(category, category)
        raise HTTPException(status_code=422, detail={
            "code": "not_in_package",
            "message": f"Il pacchetto del cliente non include «{label}»: scegli «Lavoro extra» o «Senza prezzo»"})
    if force or not client or not client.package:
        return
    chk = credit_check(db, client, category, exclude_post_id=exclude_post_id, exclude_task_id=exclude_task_id)
    if chk and chk["remaining"] <= 0:
        raise HTTPException(status_code=409, detail={
            "code": "credits_exhausted", "message": CREDITS_EXHAUSTED_MSG, "content_type": category, **chk})


def check_assignee(db, user: User, assignee_id):
    if assignee_id is None:
        return
    if user.role != "admin" and assignee_id != user.id:
        raise HTTPException(status_code=403, detail="Puoi assegnare i task solo a te stesso")
    assignee = db.get(User, int(assignee_id))
    if not assignee:
        raise HTTPException(status_code=404, detail="Utente non trovato")
    if not assignee.active:
        raise HTTPException(status_code=422, detail="Non puoi assegnare un task a un utente disattivato")


def _new_due_date(data: dict, t: Task, post: Post | None, publish_at: datetime | None, creating: bool):
    if data.get("due_date"):
        return data["due_date"]
    if "due_date" in data:  # svuotata: il giorno della pubblicazione (se c'è)
        return publish_at.date() if publish_at else None
    if creating or not t.due_date:
        return publish_at.date() if publish_at else t.due_date
    if post and publish_at and post.scheduled_at != publish_at:
        # Pubblicazione spostata: la scadenza si sposta degli stessi giorni (resta uguale se coincidevano).
        return t.due_date + (publish_at.date() - post.scheduled_at.date())
    return t.due_date


def save_job(db, user: User, data: dict, task: Task | None = None, *, strict: bool = True, force: bool = False,
             auto_title: bool = False) -> JobResult:
    """Crea (``task`` None) o aggiorna un lavoro con il suo contenuto e il suo pagamento. Non fa commit.

    ``data`` contiene solo i campi inviati: quelli assenti restano com'erano. Chiavi: client_id, category,
    title, description, publish_at, due_date, assignee_id, priority, billing_mode, price / list_price /
    discount_type / discount_value, status, duration_minutes, caption, hashtags, start_date.
    ``strict=False`` e ``force`` servono alle vecchie route /posts (che non conoscevano la fatturazione);
    ``auto_title`` mantiene il loro titolo automatico del task ("Montaggio Reel - Cliente").
    """
    creating = task is None
    t = task or Task(created_by=user.id, status="da_fare", priority="media")
    post = None if creating else t.post
    old_mode = None if creating else billing_mode_of(t)
    old_client_id, old_category = t.client_id, t.category_service or (post.content_type if post else None)

    client_id = data.get("client_id", t.client_id)
    client = db.get(Client, client_id) if client_id else None
    if client_id and not client:
        raise HTTPException(status_code=404, detail="Cliente non trovato")
    category = data.get("category") or old_category
    if strict and not client:
        raise HTTPException(status_code=422, detail="Seleziona il cliente del lavoro")
    if category not in JOB_TYPES:
        raise HTTPException(status_code=422, detail="Seleziona il tipo di lavoro")

    if "publish_at" in data:
        publish_at = naive(data["publish_at"]) if data["publish_at"] else None
    else:
        publish_at = post.scheduled_at if post else None
    if publish_at and category not in CALENDAR_TYPES:
        raise HTTPException(status_code=422, detail=f"Il tipo «{JOB_TYPE_LABELS[category]}» non va nel calendario: "
                                                    "togli la data di pubblicazione")
    if (publish_at or post) and user.role != "admin":
        raise HTTPException(status_code=403, detail="Solo l'amministratore può programmare o modificare i contenuti "
                                                    "del calendario")
    if "assignee_id" in data:
        check_assignee(db, user, data["assignee_id"])
    new_status = data.get("status")
    if new_status == "completato" and t.status != "completato":
        raise HTTPException(status_code=409, detail="Usa la finestra Completa per registrare il compenso dell'operatore")

    # ---------------------------------------------------------------- fatturazione
    mode = data.get("billing_mode") or old_mode or ("incluso" if included_allowed(client, category) else "extra")
    became_included = mode == "incluso" and (
        old_mode != "incluso" or client_id != old_client_id or category != old_category)
    if became_included:
        check_included(db, client, category, exclude_task_id=t.id, exclude_post_id=post.id if post else None,
                       strict=strict, force=force)
    if mode == "extra":
        if set(PRICE_KEYS) & data.keys():
            src = {"list_price": t.list_price, "discount_type": t.discount_type,
                   "discount_value": t.discount_value or 0} if old_mode == "extra" else {}
            src.update({k: data[k] for k in ("discount_type", "discount_value") if k in data})
            # "price" (o "list_price") è il prezzo di listino; lo sconto, se c'è, dà il prezzo finale.
            listed = next((data[k] for k in ("list_price", "price", "price_charged_to_client")
                           if data.get(k) is not None), None)
            if listed is not None:
                src["list_price"] = listed
            out = {}
            price_fields(src, out)
            t.price_charged_to_client, t.list_price = out["price_charged_to_client"], out["list_price"]
            t.discount_type, t.discount_value = out["discount_type"], out["discount_value"]
        elif old_mode != "extra":
            t.price_charged_to_client = 0
        if (t.price_charged_to_client or 0) <= 0:
            raise HTTPException(status_code=422, detail={
                "code": "price_required", "message": "Inserisci un prezzo maggiore di zero per il lavoro extra"})
    else:
        t.price_charged_to_client, t.list_price, t.discount_type, t.discount_value = 0, None, None, 0
    t.billing_mode = mode
    t.subscription_included = mode == "incluso"
    t.activity_type = "SUBSCRIPTION" if mode == "incluso" else "SINGLE_JOB"
    if mode == "incluso" and (became_included or t.cycle_number is None) and client:
        t.cycle_number = client.cycle_number or 1

    # ---------------------------------------------------------------- task
    title = data.get("title", post.title if post and t.auto_generated else t.title)
    if not title or not str(title).strip():
        raise HTTPException(status_code=422, detail="Inserisci il titolo del lavoro")
    title = str(title).strip()
    brief = data["description"] if "description" in data else (post.description if post and t.auto_generated else t.description)
    brief = (brief or "").strip() or None
    t.due_date = _new_due_date(data, t, post, publish_at, creating)
    t.client_id, t.category_service = client_id, category
    if auto_title and publish_at:
        t.title = f"{TASK_PREFIX[category]} - {client.name if client else ''}"
        t.description = title
    else:
        t.title, t.description = title, brief
        if post or publish_at:
            t.auto_generated = False
    for key in ("assignee_id", "priority", "start_date"):
        if key in data:
            setattr(t, key, data[key])
    if creating:
        db.add(t)
    db.flush()

    # ---------------------------------------------------------------- contenuto del calendario
    result = JobResult(task=t)
    if publish_at:
        if post is None:
            post = Post(client_id=client_id, title=title, content_type=category, scheduled_at=publish_at,
                        description=brief, cycle_number=(client.cycle_number or 1) if client else 1,
                        status="consegnato" if t.status == "completato" else "programmato")
            db.add(post)
            db.flush()
            t.post_id = post.id
            t.post = post
        else:
            if client_id != post.client_id or became_included:
                post.cycle_number = (client.cycle_number or 1) if client else post.cycle_number
            post.client_id, post.content_type, post.scheduled_at = client_id, category, publish_at
            post.title, post.description = title, brief
        if "duration_minutes" in data and data["duration_minutes"]:
            post.duration_minutes = data["duration_minutes"]
        if "caption" in data:
            post.caption = (data["caption"] or "").strip() or None
        if "hashtags" in data:
            post.hashtags = normalize_hashtags(data["hashtags"])
        result.push_post_id = post.id
    elif post is not None:
        # Data di pubblicazione tolta: il contenuto va nel cestino, il lavoro resta in bacheca.
        result.delete_event_id, post.google_event_id = post.google_event_id, None
        soft_delete(db, post, user)
        t.post_id = None

    if new_status and new_status != t.status:
        apply_task_status(t, new_status)
    db.flush()
    sync_payments(db, t, user)
    follow_due_date(t)
    return result


def delete_job(db, user: User, t: Task) -> str | None:
    """Mette nel cestino il lavoro, il suo contenuto e le rate non incassate (i lavori registrati restano).
    Restituisce l'evento Google da eliminare dopo il commit."""
    if user.role != "admin" and t.created_by != user.id:
        raise HTTPException(status_code=403, detail="Solo l'amministratore o chi ha creato il lavoro può eliminarlo")
    post = t.post
    if post is not None and user.role != "admin":
        raise HTTPException(status_code=403, detail="Solo l'amministratore può eliminare i contenuti del calendario")
    event_id = None
    if post is not None:
        event_id, post.google_event_id = post.google_event_id, None
    soft_delete(db, t, user, [post, *unpaid_payments(t)])
    return event_id


def move_publish(db, post: Post, new_date: date):
    """Sposta un contenuto su un altro giorno mantenendo l'ora; la scadenza del lavoro si sposta degli stessi
    giorni. Non fa commit."""
    old = post.scheduled_at
    post.scheduled_at = datetime.combine(new_date, old.time())
    t = post.task
    if t is not None:
        if t.due_date:
            t.due_date = t.due_date + (new_date - old.date())
        else:
            t.due_date = new_date
        follow_due_date(t)
    return t


def ensure_task_for_post(db, post: Post) -> Task:
    """Contenuti dei dati precedenti senza task: crea il task (incluso, come contava già il credito)."""
    from services import sync_task_for_post
    if post.task is not None:
        return post.task
    t = sync_task_for_post(db, post, post.client.name if post.client else "")
    db.flush()
    return t


__all__ = ["CALENDAR_TYPES", "JOB_TYPES", "JobResult", "save_job", "delete_job", "move_publish", "sync_payments",
           "follow_due_date", "price_fields", "unpaid_payments", "check_assignee", "check_included",
           "ensure_task_for_post", "naive", "utcnow"]
