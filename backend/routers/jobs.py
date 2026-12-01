"""API unica dei lavori (Calendario, Bacheca, scheda cliente). Vedi job_service.py per le regole."""
from datetime import date, datetime
from typing import Literal, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from database import get_db
from google_sync import delete_event, push_post
from job_service import JOB_TYPES, delete_job, ensure_task_for_post, save_job
from models import Post, Task, User
from routers.editorial import task_out, _task_for_edit
from absences import task_availability_warning
from security import get_current_user, require_admin

router = APIRouter()
JobType = Literal[JOB_TYPES]
BillingMode = Literal["incluso", "extra", "gratuito"]
TaskStatus = Literal["da_fare", "in_corso", "in_revisione", "completato"]
Priority = Literal["bassa", "media", "alta"]


class JobIn(BaseModel):
    client_id: int
    category: JobType
    title: str = Field(min_length=1, max_length=200)
    description: Optional[str] = None
    publish_at: Optional[datetime] = None  # data e ora di pubblicazione/ripresa: se c'è, il lavoro va nel calendario
    due_date: Optional[date] = None  # scadenza del lavoro; vuota = giorno di publish_at
    assignee_id: Optional[int] = None
    priority: Priority = "media"
    billing_mode: Optional[BillingMode] = None  # vuoto = incluso se il pacchetto lo prevede, altrimenti extra
    price: Optional[float] = Field(default=None, ge=0)  # prezzo di listino del lavoro extra
    discount_type: Optional[Literal["percent", "amount"]] = None
    discount_value: Optional[float] = Field(default=None, ge=0)
    status: Optional[TaskStatus] = None
    duration_minutes: Optional[int] = Field(default=None, ge=5, le=1440)
    caption: Optional[str] = None
    hashtags: Optional[str] = None


class JobPatch(BaseModel):
    client_id: Optional[int] = None
    category: Optional[JobType] = None
    title: Optional[str] = Field(default=None, min_length=1, max_length=200)
    description: Optional[str] = None
    publish_at: Optional[datetime] = None
    due_date: Optional[date] = None
    assignee_id: Optional[int] = None
    priority: Optional[Priority] = None
    billing_mode: Optional[BillingMode] = None
    price: Optional[float] = Field(default=None, ge=0)
    discount_type: Optional[Literal["percent", "amount"]] = None
    discount_value: Optional[float] = Field(default=None, ge=0)
    status: Optional[TaskStatus] = None
    duration_minutes: Optional[int] = Field(default=None, ge=5, le=1440)
    caption: Optional[str] = None
    hashtags: Optional[str] = None


def job_out(db, t: Task) -> dict:
    """Task con i dati del contenuto collegato: tutto quello che serve alla finestra Lavoro."""
    d = task_out(t)
    p = t.post
    d.update({
        "category": t.category_service or (p.content_type if p else None),
        "title": t.title if not (p and t.auto_generated) else p.title,
        "description": t.description if not (p and t.auto_generated) else p.description,
        "duration_minutes": p.duration_minutes if p else None,
        "caption": p.caption if p else None,
        "hashtags": p.hashtags if p else None,
        "google_event_id": p.google_event_id if p else None,
        "availability_warning": task_availability_warning(db, t),
    })
    return d


def _google(bg: BackgroundTasks, res):
    if res.push_post_id:
        bg.add_task(push_post, res.push_post_id)
    if res.delete_event_id:
        bg.add_task(delete_event, res.delete_event_id)


@router.post("/jobs")
def create_job(body: JobIn, bg: BackgroundTasks, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    res = save_job(db, user, body.model_dump(exclude_none=True))
    db.commit()
    _google(bg, res)
    return job_out(db, res.task)


@router.get("/jobs/{task_id}")
def get_job(task_id: int, _: User = Depends(get_current_user), db: Session = Depends(get_db)):
    t = db.get(Task, task_id)
    if not t:
        raise HTTPException(status_code=404, detail="Lavoro non trovato")
    return job_out(db, t)


@router.put("/jobs/{task_id}")
def update_job(task_id: int, body: JobPatch, bg: BackgroundTasks, user: User = Depends(get_current_user),
               db: Session = Depends(get_db)):
    t = _task_for_edit(db, task_id, user)
    res = save_job(db, user, body.model_dump(exclude_unset=True), t)
    db.commit()
    _google(bg, res)
    return job_out(db, res.task)


@router.delete("/jobs/{task_id}")
def remove_job(task_id: int, bg: BackgroundTasks, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    t = db.get(Task, task_id)
    if not t:
        raise HTTPException(status_code=404, detail="Lavoro non trovato")
    event_id = delete_job(db, user, t)
    db.commit()
    if event_id:
        bg.add_task(delete_event, event_id)
    return {"ok": True}


@router.post("/jobs/from-post/{post_id}")
def job_from_post(post_id: int, _: User = Depends(require_admin), db: Session = Depends(get_db)):
    """Lavoro di un contenuto del calendario; per i contenuti dei dati precedenti senza task lo crea."""
    p = db.get(Post, post_id)
    if not p:
        raise HTTPException(status_code=404, detail="Contenuto non trovato")
    t = ensure_task_for_post(db, p)
    db.commit()
    return job_out(db, t)
