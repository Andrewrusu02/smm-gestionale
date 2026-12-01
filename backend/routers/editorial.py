from datetime import date, datetime, time, timedelta
from typing import Literal, Optional
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session
from database import get_db
from google_sync import delete_event, push_post
from models import Client, Contract, Post, Task, User, WorkLog
from security import get_current_user, require_admin
from avatars import avatar_url
from trash import soft_delete
from absences import task_availability_warning
from services import (apply_task_status, billing_mode_of, task_credit_check, task_dict, client_color)
from job_service import (check_assignee, check_included, ensure_task_for_post, follow_due_date, move_publish, price_fields,
                  save_job, sync_payments, unpaid_payments)

router = APIRouter()
ContentType = Literal["reel", "storia", "carosello", "grafica", "post", "sessione"]
TaskStatus = Literal["da_fare", "in_corso", "in_revisione", "completato"]
Priority = Literal["bassa", "media", "alta"]
ServiceCategory = Literal["reel", "carosello", "grafica", "sessione", "copywriting_script", "altro"]
BillingMode = Literal["incluso", "extra", "gratuito"]


class PostIn(BaseModel):
    client_id: int
    title: str = Field(min_length=1)
    content_type: ContentType
    scheduled_at: datetime
    duration_minutes: int = Field(default=60, ge=5, le=1440)
    description: Optional[str] = None
    # Facoltativi: se non vengono inviati restano com'erano (compatibilità con i client precedenti).
    caption: Optional[str] = None
    hashtags: Optional[str] = None


POST_OPTIONAL = {"caption", "hashtags"}


class TaskIn(BaseModel):
    title: str = Field(min_length=1)
    description: Optional[str] = None
    client_id: Optional[int] = None
    status: TaskStatus = "da_fare"
    priority: Priority = "media"
    assignee_id: Optional[int] = None
    due_date: Optional[date] = None
    start_date: Optional[date] = None
    price_charged_to_client: float = Field(default=0, ge=0)
    category_service: ServiceCategory
    activity_type: Literal["SINGLE_JOB", "SUBSCRIPTION"] = "SINGLE_JOB"
    contract_id: Optional[int] = None
    subscription_included: bool = False
    # Prezzo con sconto: se list_price è indicato, il prezzo finale viene calcolato qui.
    list_price: Optional[float] = Field(default=None, ge=0)
    discount_type: Optional[Literal["percent", "amount"]] = None
    discount_value: float = Field(default=0, ge=0)
    # Lavoro extra senza prezzo (incluso in un accordo): nessun pagamento viene creato.
    no_price: bool = False
    # Fatturazione esplicita (nuovo); se assente vale la regola di prima (incluso se ci sono crediti).
    billing_mode: Optional[BillingMode] = None


class TaskPatch(BaseModel):
    title: Optional[str] = Field(default=None, min_length=1)
    description: Optional[str] = None
    client_id: Optional[int] = None
    status: Optional[TaskStatus] = None
    priority: Optional[Priority] = None
    assignee_id: Optional[int] = None
    due_date: Optional[date] = None
    start_date: Optional[date] = None
    price_charged_to_client: Optional[float] = Field(default=None, ge=0)
    category_service: Optional[ServiceCategory] = None
    activity_type: Optional[Literal["SINGLE_JOB", "SUBSCRIPTION"]] = None
    contract_id: Optional[int] = None
    subscription_included: Optional[bool] = None
    list_price: Optional[float] = Field(default=None, ge=0)
    discount_type: Optional[Literal["percent", "amount"]] = None
    discount_value: Optional[float] = Field(default=None, ge=0)
    billing_mode: Optional[BillingMode] = None


def post_out(p: Post):
    d = p.to_dict()
    d["client_name"] = p.client.name if p.client else None
    d["client_color"] = client_color(p.client)
    t = p.task
    d["task_id"] = t.id if t else None
    d["task_status"] = t.status if t else None
    d["assignee_name"] = t.assignee.name if t and t.assignee else None
    d["assignee_avatar_url"] = avatar_url(t.assignee) if t and t.assignee else None
    # Dati del lavoro collegato (stessa fatturazione per contenuto e task).
    d["post_id"] = p.id
    d["publish_at"] = d["scheduled_at"]
    d["assignee_id"] = t.assignee_id if t else None
    d["billing_mode"] = billing_mode_of(t) if t else "incluso"
    d["price"] = t.price_charged_to_client if t else 0
    d["due_date"] = t.due_date.isoformat() if t and t.due_date else None
    d["task_title"] = t.title if t else None
    return d


def task_out(t: Task):
    d = task_dict(t)
    d["client_name"] = t.client.name if t.client else None
    d["client_color"] = client_color(t.client)
    d["assignee_name"] = t.assignee.name if t.assignee else None
    d["assignee_avatar_url"] = avatar_url(t.assignee) if t.assignee else None
    d["post_scheduled_at"] = t.post.scheduled_at.isoformat() if t.post else None
    d["post_content_type"] = t.post.content_type if t.post else None
    d["publish_at"] = d["post_scheduled_at"]
    d["post_title"] = t.post.title if t.post else None
    d["post_status"] = t.post.status if t.post else None
    active_payments = [p for p in t.payments if p.deleted_at is None]
    d["payment_id"] = active_payments[0].id if active_payments else None
    return d


def _client_or_404(db, cid):
    c = db.get(Client, cid)
    if not c:
        raise HTTPException(status_code=404, detail="Cliente non trovato")
    return c


@router.get("/posts")
def list_posts(start: Optional[date] = None, end: Optional[date] = None, client_id: Optional[int] = None,
               content_type: Optional[str] = None, _: User = Depends(get_current_user), db: Session = Depends(get_db)):
    q = db.query(Post)
    if start:
        q = q.filter(Post.scheduled_at >= datetime.combine(start, time.min))
    if end:
        q = q.filter(Post.scheduled_at < datetime.combine(end + timedelta(days=1), time.min))
    if client_id:
        q = q.filter(Post.client_id == client_id)
    if content_type:
        q = q.filter(Post.content_type.in_(content_type.split(",")))
    return [post_out(p) for p in q.order_by(Post.scheduled_at).all()]


def _post_job_data(body: PostIn) -> dict:
    """Campi di un contenuto (vecchio formato) per la logica unica dei lavori."""
    data = {"client_id": body.client_id, "category": body.content_type, "title": body.title,
            "description": body.description, "publish_at": body.scheduled_at, "duration_minutes": body.duration_minutes}
    data.update({k: getattr(body, k) for k in POST_OPTIONAL if k in body.model_fields_set})
    return data


@router.post("/posts")
def create_post(body: PostIn, bg: BackgroundTasks, force: bool = False, user: User = Depends(require_admin),
                db: Session = Depends(get_db)):
    """Vecchia route del calendario: crea un lavoro "incluso" con il suo contenuto (con ``force`` anche oltre i
    crediti, come prima). Il nuovo frontend usa POST /jobs."""
    _client_or_404(db, body.client_id)
    res = save_job(db, user, {**_post_job_data(body), "billing_mode": "incluso"}, strict=False, force=force,
                   auto_title=True)
    db.commit()
    bg.add_task(push_post, res.push_post_id)
    return post_out(res.task.post)


@router.put("/posts/{post_id}")
def update_post(post_id: int, body: PostIn, bg: BackgroundTasks, force: bool = False, user: User = Depends(require_admin),
                db: Session = Depends(get_db)):
    p = db.get(Post, post_id)
    if not p:
        raise HTTPException(status_code=404, detail="Contenuto non trovato")
    _client_or_404(db, body.client_id)
    t = ensure_task_for_post(db, p)
    res = save_job(db, user, _post_job_data(body), t, strict=False, force=force, auto_title=bool(t.auto_generated))
    db.commit()
    bg.add_task(push_post, res.push_post_id)
    return post_out(p)


@router.delete("/posts/{post_id}")
def delete_post(post_id: int, bg: BackgroundTasks, user: User = Depends(require_admin), db: Session = Depends(get_db)):
    p = db.get(Post, post_id)
    if not p:
        raise HTTPException(status_code=404, detail="Contenuto non trovato")
    event_id, t = p.google_event_id, p.task
    # Nel cestino: il contenuto e il suo task se non completato (con lavori e rate non incassate).
    # Un task completato resta (è lavoro fatto) e ritrova il contenuto se questo viene ripristinato.
    linked = []
    if t and t.status != "completato":
        linked = [t, *db.query(WorkLog).filter(WorkLog.task_id == t.id).all(), *unpaid_payments(t)]
    p.google_event_id = None  # al ripristino viene creato un nuovo evento Google
    soft_delete(db, p, user, linked)
    db.commit()
    if event_id:
        bg.add_task(delete_event, event_id)
    return {"ok": True}


@router.get("/tasks")
def list_tasks(status: Optional[str] = None, client_id: Optional[int] = None, assignee_id: Optional[int] = None,
               mine: bool = False, unassigned: bool = False, completed_days: Optional[int] = None,
               due_from: Optional[date] = None, due_to: Optional[date] = None,
               user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    q = db.query(Task)
    if due_from or due_to:
        # Scadenze del calendario: anche i lavori completati (mostrati con la spunta).
        q = q.filter(Task.due_date.isnot(None))
        if due_from:
            q = q.filter(Task.due_date >= due_from)
        if due_to:
            q = q.filter(Task.due_date <= due_to)
        if status:
            q = q.filter(Task.status.in_(status.split(",")))
    elif completed_days:
        # Completati negli ultimi N giorni (filtro "Completati ultimi 7 giorni" della bacheca).
        since = datetime.combine(date.today() - timedelta(days=max(1, min(completed_days, 90))), time.min)
        q = q.filter(Task.status == "completato", Task.completed_at >= since)
    elif status:
        q = q.filter(Task.status.in_(status.split(",")))
    else:
        q = q.filter(Task.status != "completato")
    if client_id:
        q = q.filter(Task.client_id == client_id)
    if assignee_id:
        q = q.filter(Task.assignee_id == assignee_id)
    if mine:
        q = q.filter(Task.assignee_id == user.id)
    if unassigned:
        q = q.filter(Task.assignee_id.is_(None))
    tasks = q.order_by(Task.due_date.is_(None), Task.due_date, Task.id.desc()).all()
    return [task_out(t) for t in tasks]


_unpaid = unpaid_payments
_check_assignee = check_assignee


@router.post("/tasks")
def create_task(body: TaskIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _check_assignee(db, user, body.assignee_id)
    client = _client_or_404(db, body.client_id) if body.client_id else None
    data = body.model_dump(exclude={"status", "activity_type", "subscription_included", "no_price", "billing_mode"})
    if body.no_price or body.billing_mode in ("incluso", "gratuito"):
        data["price_charged_to_client"], data["list_price"] = 0, None
    price_fields(data, data)
    if data.get("contract_id"):
        contract = db.get(Contract, data["contract_id"])
        if not client or not contract or contract.client_id != client.id or contract.status != "ACTIVE":
            raise HTTPException(status_code=422, detail="L'abbonamento selezionato non è attivo per questo cliente")
    if body.billing_mode:
        mode = body.billing_mode
        if mode == "incluso":
            check_included(db, client, body.category_service, strict=False)
    else:
        # Regola di prima: incluso se il pacchetto ha crediti per la categoria, altrimenti extra o senza prezzo.
        credit = task_credit_check(db, client, body.category_service) if client else None
        mode = "incluso" if credit and credit["remaining"] > 0 else "gratuito" if body.no_price else "extra"
    if mode == "extra" and data["price_charged_to_client"] <= 0:
        raise HTTPException(status_code=422, detail="Inserisci un prezzo per il Lavoro Extra "
                                                    "oppure scegli «Senza prezzo / incluso in un accordo»")
    included = mode == "incluso"
    if mode != "extra":
        data["price_charged_to_client"] = 0
        data["list_price"], data["discount_type"], data["discount_value"] = None, None, 0
    data["billing_mode"] = mode
    data["subscription_included"] = included
    data["activity_type"] = "SUBSCRIPTION" if included else "SINGLE_JOB"
    data["cycle_number"] = (client.cycle_number or 1) if included and client else None
    t = Task(**data, created_by=user.id, status="da_fare")
    db.add(t)
    db.flush()
    sync_payments(db, t, user)
    db.commit()
    return task_out_checked(db, t)


_price_fields = price_fields


def task_out_checked(db, t: Task):
    """Task con l'eventuale avviso se l'assegnatario è in ferie o non disponibile nel periodo del task."""
    d = task_out(t)
    d["availability_warning"] = task_availability_warning(db, t)
    return d


def _task_for_edit(db, task_id, user: User) -> Task:
    t = db.get(Task, task_id)
    if not t:
        raise HTTPException(status_code=404, detail="Task non trovato")
    if user.role != "admin" and user.id not in (t.assignee_id, t.created_by):
        raise HTTPException(status_code=403, detail="Puoi modificare solo i task presi in carico da te")
    return t


@router.put("/tasks/{task_id}")
def update_task(task_id: int, body: TaskPatch, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    t = _task_for_edit(db, task_id, user)
    data = body.model_dump(exclude_unset=True)
    if "assignee_id" in data:
        _check_assignee(db, user, data["assignee_id"])
    if data.get("client_id"):
        _client_or_404(db, data["client_id"])
    new_status = data.pop("status", None)
    if new_status == "completato":
        raise HTTPException(status_code=409, detail="Usa la finestra Completa per registrare il compenso dell'operatore")
    if {"list_price", "discount_type", "discount_value", "price_charged_to_client"} & data.keys():
        current = {"list_price": t.list_price, "discount_type": t.discount_type, "discount_value": t.discount_value or 0,
                   "price_charged_to_client": t.price_charged_to_client}
        if {"list_price", "discount_type", "discount_value"} & data.keys():
            _price_fields({**current, **data}, data)
        else:  # solo il prezzo (form precedenti): diventa anche il listino, senza sconto
            _price_fields({"price_charged_to_client": data["price_charged_to_client"]}, data)
    mode_before = billing_mode_of(t)
    old_client_id, old_category = t.client_id, t.category_service
    explicit_mode = data.pop("billing_mode", None)
    for k, v in data.items():
        setattr(t, k, v)
    # Fatturazione: esplicita (nuovo) oppure ricavata come prima da prezzo e "incluso nell'abbonamento".
    if explicit_mode:
        mode = explicit_mode
    elif {"price_charged_to_client", "subscription_included"} & data.keys():
        mode = ("incluso" if t.subscription_included else "extra" if (t.price_charged_to_client or 0) > 0
                else "gratuito" if mode_before == "extra" else mode_before)
    else:
        mode = mode_before
    if mode == "incluso" and (mode_before != "incluso" or t.client_id != old_client_id
                              or t.category_service != old_category):
        client = db.get(Client, t.client_id) if t.client_id else None
        check_included(db, client, t.category_service, exclude_task_id=t.id, exclude_post_id=t.post_id, strict=False)
        if client:
            t.cycle_number = client.cycle_number or 1
    if mode == "extra" and (t.price_charged_to_client or 0) <= 0:
        raise HTTPException(status_code=422, detail="Inserisci un prezzo per il Lavoro Extra "
                                                    "oppure scegli «Senza prezzo / incluso in un accordo»")
    if mode != "extra" and mode != mode_before:
        t.price_charged_to_client, t.list_price, t.discount_type, t.discount_value = 0, None, None, 0
    if mode != mode_before:
        t.subscription_included = mode == "incluso"
        t.activity_type = "SUBSCRIPTION" if mode == "incluso" else "SINGLE_JOB"
    t.billing_mode = mode
    if explicit_mode or {"price_charged_to_client", "subscription_included"} & data.keys():
        sync_payments(db, t, user)
    if "due_date" in data:
        follow_due_date(t)
    if new_status:
        apply_task_status(t, new_status)
    db.commit()
    return task_out_checked(db, t)


@router.delete("/tasks/{task_id}")
def delete_task(task_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    t = db.get(Task, task_id)
    if not t:
        raise HTTPException(status_code=404, detail="Task non trovato")
    if user.role != "admin" and t.created_by != user.id:
        raise HTTPException(status_code=403, detail="Solo l'amministratore o chi ha creato il task può eliminarlo")
    # Nel cestino con le rate non incassate; i lavori già registrati restano (compensi e resoconti).
    soft_delete(db, t, user, _unpaid(t))
    db.commit()
    return {"ok": True}


@router.post("/tasks/{task_id}/claim")
def claim_task(task_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    t = db.get(Task, task_id)
    if not t:
        raise HTTPException(status_code=404, detail="Task non trovato")
    if t.assignee_id and t.assignee_id != user.id:
        raise HTTPException(status_code=409, detail=f"Task già preso in carico da {t.assignee.name}")
    t.assignee_id = user.id
    if t.status == "da_fare":
        t.status = "in_corso"
    db.commit()
    return task_out_checked(db, t)


@router.post("/tasks/{task_id}/release")
def release_task(task_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    t = db.get(Task, task_id)
    if not t:
        raise HTTPException(status_code=404, detail="Task non trovato")
    if user.role != "admin" and t.assignee_id != user.id:
        raise HTTPException(status_code=403, detail="Non hai in carico questo task")
    t.assignee_id = None
    if t.status == "in_corso":
        t.status = "da_fare"
    db.commit()
    return task_out_checked(db, t)


@router.get("/me/overview")
def my_overview(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    today = date.today()
    month_start = date(today.year, today.month, 1)
    mine = db.query(Task).filter(Task.assignee_id == user.id, Task.status != "completato") \
        .order_by(Task.due_date.is_(None), Task.due_date).all()
    completed = db.query(Task).filter(Task.assignee_id == user.id, Task.status == "completato",
                                      Task.completed_at >= datetime.combine(month_start, time.min)).count()
    hours = db.query(func.sum(WorkLog.hours)).filter(WorkLog.user_id == user.id, WorkLog.date >= month_start).scalar() or 0
    upcoming = db.query(Post).filter(Post.scheduled_at >= datetime.combine(today, time.min),
                                     Post.scheduled_at < datetime.combine(today + timedelta(days=8), time.min)) \
        .order_by(Post.scheduled_at).limit(12).all()
    unassigned = db.query(Task).filter(Task.assignee_id.is_(None), Task.status != "completato").count()
    return {
        "my_tasks": [task_out(t) for t in mine],
        "completed_month": completed,
        "hours_month": round(hours, 2),
        "upcoming_posts": [post_out(p) for p in upcoming],
        "unassigned_count": unassigned,
    }


class MoveIn(BaseModel):
    date: date


@router.post("/posts/{post_id}/move")
def move_post(post_id: int, body: MoveIn, _: User = Depends(require_admin), db: Session = Depends(get_db)):
    """Sposta un contenuto su un altro giorno mantenendo l'ora; aggiorna il task collegato e l'evento Google.

    L'evento Google viene aggiornato subito (non in background): se l'aggiornamento fallisce, lo spostamento
    viene annullato e il client riceve un errore da mostrare.
    """
    from google_sync import _push, get_service
    p = db.get(Post, post_id)
    if not p:
        raise HTTPException(status_code=404, detail="Contenuto non trovato")
    move_publish(db, p, body.date)
    db.flush()
    google = False
    try:
        svc = get_service(db)
        if svc:
            _push(db, svc, p)
            google = True
    except Exception as e:  # noqa: BLE001
        db.rollback()
        raise HTTPException(status_code=502, detail=f"Google Calendar non ha accettato lo spostamento: {e}")
    db.commit()
    out = post_out(p)
    out["google_updated"] = google
    return out
