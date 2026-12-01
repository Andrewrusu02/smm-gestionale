import { useEffect, useMemo, useState } from "react";
import { AlarmClock, CalendarDays, Check, CheckCircle2, Hand, MoreHorizontal, Pencil, Plus, Search, Undo2, UserRound } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Chip, Loading, NativeSelect, PageHeader, UserAvatar } from "@/components/common";
import JobDialog from "@/pages/JobDialog";
import CompleteTaskDialog from "@/pages/CompleteTaskDialog";
import { useAuth } from "@/context/AuthContext";
import { api, errMsg, useApi } from "@/lib/api";
import { BILLING_MODES, billingLabel, fmtDate, fmtDayMonth, PRIORITY, TASK_STATUSES, todayISO } from "@/lib/constants";
import { cn } from "@/lib/utils";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useUrlParam } from "@/lib/useUrlParam";

function TaskCard({ t, me, isAdmin, onClaim, onRelease, onMove, onEdit, onComplete }) {
  const mine = t.assignee_id === me.id;
  const canEdit = isAdmin || mine || t.created_by === me.id;
  const done = t.status === "completato";
  const late = t.due_date && !done && t.due_date < todayISO();
  const canClaim = !t.assignee_id && !done;
  const canRelease = (mine || (isAdmin && t.assignee_id)) && !done;
  return (
    <div draggable={canEdit && !done} onDragStart={(e) => e.dataTransfer.setData("text/plain", String(t.id))} data-testid={`task-card-${t.id}`}
      onClick={() => onEdit(t)} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter") onEdit(t); }}
      className={cn("group relative cursor-pointer rounded-xl border border-slate-200 bg-white px-3 py-2.5 shadow-sm transition-shadow hover:shadow-md", canEdit && !done && "active:cursor-grabbing")}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          {t.priority === "alta" && <Chip className={cn("mb-1", PRIORITY.alta.chip)} testId={`task-priority-${t.id}`}>Alta</Chip>}
          <button type="button" onClick={(e) => { e.stopPropagation(); onEdit(t); }} title={t.description || t.title}
            className={cn("block w-full text-left text-sm font-semibold leading-snug hover:text-accent-700", done ? "text-slate-500" : "text-slate-800")} data-testid={`task-title-${t.id}`}>
            {done && <CheckCircle2 className="mr-1 inline h-3.5 w-3.5 text-emerald-600" />}{t.post_title && t.auto_generated ? t.post_title : t.title}
          </button>
          <p className="mt-0.5 truncate text-xs text-slate-500">{t.client_name || "Interno"}</p>
          {(t.publish_at || t.due_date) && (
            <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-xs text-slate-500" data-testid={`task-dates-${t.id}`}>
              {t.publish_at && <span className="inline-flex items-center gap-1" title="Pubblicazione nel calendario"><CalendarDays className="h-3.5 w-3.5" />esce {fmtDayMonth(t.publish_at)}</span>}
              {t.publish_at && t.due_date && <span aria-hidden>·</span>}
              {t.due_date && <span className={cn("inline-flex items-center gap-1", late && "font-semibold text-rose-600")} title={late ? "Scadenza passata" : "Scadenza del lavoro"}><AlarmClock className="h-3.5 w-3.5" />scade {fmtDayMonth(t.due_date)}</span>}
            </p>
          )}
        </div>
        {canEdit && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" aria-label="Azioni" data-testid={`task-menu-${t.id}`} onClick={(e) => e.stopPropagation()}
                className="-mr-1 shrink-0 rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
                <MoreHorizontal className="h-4 w-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48" onClick={(e) => e.stopPropagation()}>
              <DropdownMenuItem onSelect={() => onEdit(t)}><Pencil className="mr-2 h-4 w-4" />Modifica</DropdownMenuItem>
              {canClaim && <DropdownMenuItem onSelect={() => onClaim(t)} data-testid={`take-charge-button-task-${t.id}`}><Hand className="mr-2 h-4 w-4" />Prendi in carico</DropdownMenuItem>}
              {canRelease && <DropdownMenuItem onSelect={() => onRelease(t)} data-testid={`release-task-${t.id}`}><Undo2 className="mr-2 h-4 w-4" />Rilascia</DropdownMenuItem>}
              {!done && <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-xs font-semibold text-slate-500">Sposta in</DropdownMenuLabel>
                {TASK_STATUSES.filter((s) => s.key !== t.status).map((s) => (
                  <DropdownMenuItem key={s.key} onSelect={() => onMove(t, s.key)} data-testid={`task-move-${t.id}-${s.key}`}>
                    <span className={cn("mr-2 h-2 w-2 rounded-full", s.bar)} />{s.label}
                  </DropdownMenuItem>
                ))}
              </>}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      <div className="mt-2 flex items-center justify-between gap-2 text-xs text-slate-500">
        <span className="flex min-w-0 items-center gap-1.5">
          {t.billing_mode && <Chip className={cn("px-2 py-0 text-[11px]", (BILLING_MODES[t.billing_mode] || BILLING_MODES.gratuito).chip)} testId={`task-billing-${t.id}`}>{billingLabel(t.billing_mode, t.price)}</Chip>}
          {done && <span className="truncate">Completato {fmtDate(t.completed_at)}</span>}
        </span>
        <span className="flex items-center gap-1.5">
          {!done && (
            <Button size="sm" onClick={(e) => { e.stopPropagation(); onComplete(t); }} data-testid={`complete-task-${t.id}`}
              className="h-6 rounded-md bg-emerald-600 px-2 text-[11px] hover:bg-emerald-700 md:opacity-0 md:focus-visible:opacity-100 md:group-hover:opacity-100">
              <Check className="mr-1 h-3 w-3" />Completa
            </Button>
          )}
          {t.assignee_name
            ? <span title={mine ? "Assegnato a te" : `Assegnato a ${t.assignee_name}`} data-testid={`task-assignee-${t.id}`}><UserAvatar name={t.assignee_name} url={t.assignee_avatar_url} size="xs" /></span>
            : <span className="flex h-6 w-6 items-center justify-center rounded-full border border-dashed border-slate-300 text-slate-400" title="Non assegnato"><UserRound className="h-3 w-3" /></span>}
        </span>
      </div>
    </div>
  );
}

export default function Tasks() {
  const { user, isAdmin } = useAuth();
  const { data: openTasks, loading, reload: reloadOpen } = useApi("/tasks");
  const [showDone, setShowDone] = useState(false);
  const { data: doneTasks, reload: reloadDone } = useApi(showDone ? "/tasks?completed_days=7" : null);
  const tasks = useMemo(() => [...(openTasks || []), ...(showDone ? doneTasks || [] : [])], [openTasks, doneTasks, showDone]);
  const reload = async () => { await Promise.all([reloadOpen(), showDone ? reloadDone() : null]); };
  const { data: clients } = useApi("/clients/basic");
  const { data: users } = useApi("/users/basic");
  const [filter, setFilter] = useState({ q: "", client: "", scope: "tutti" });
  useUrlParam("q", (v) => setFilter((f) => ({ ...f, q: v })));
  const [dialog, setDialog] = useState({ open: false, task: null });
  const [over, setOver] = useState(null);
  // Lavori creati o modificati da altre finestre (es. calendario): ricarica.
  useEffect(() => {
    const h = () => { reloadOpen(); if (showDone) reloadDone(); };
    window.addEventListener("jobs:reload", h);
    return () => window.removeEventListener("jobs:reload", h);
  }, [reloadOpen, reloadDone, showDone]);

  const visible = useMemo(() => tasks.filter((t) =>
    `${t.title} ${t.client_name || ""}`.toLowerCase().includes(filter.q.toLowerCase()) &&
    (!filter.client || String(t.client_id) === filter.client) &&
    (filter.scope === "tutti" || (filter.scope === "miei" ? t.assignee_id === user.id : !t.assignee_id))), [tasks, filter, user.id]);

  const act = async (fn, ok) => {
    try {
      await fn();
      await reload();
      if (ok) toast.success(ok);
    } catch (e) {
      toast.error(errMsg(e));
    }
  };
  const claim = (t) => act(() => api.post(`/tasks/${t.id}/claim`), "Task preso in carico");
  const release = (t) => act(() => api.post(`/tasks/${t.id}/release`), "Task rilasciato");
  const move = (t, status) => {
    if (t.status === status) return;
    if (status === "completato") {
    setDialog({ open: true, task: t, complete: true });
    return;
    }
    act(() => api.put(`/tasks/${t.id}`, { status }), status === "completato" ? "Task completato" : null);
  };
  const drop = (status) => (e) => {
    e.preventDefault();
    setOver(null);
    const t = tasks.find((x) => String(x.id) === e.dataTransfer.getData("text/plain"));
    if (t) move(t, status);
  };

  return (
    <div data-testid="tasks-page">
      <PageHeader eyebrow="Hub operativo" title="Bacheca lavori" subtitle="Lavori di tutti i clienti, anche quelli programmati nel calendario: trascina le card per cambiare stato."
        actions={<Button onClick={() => setDialog({ open: true, task: null, complete: false })} className="rounded-xl bg-accent-600 hover:bg-accent-700" data-testid="add-task-button"><Plus className="mr-2 h-4 w-4" />Nuovo lavoro</Button>} />
      <div className="mb-5 flex flex-col gap-3 md:flex-row md:items-center">
        <div className="relative md:w-72">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input placeholder="Cerca task o cliente..." value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} className="bg-white pl-9" data-testid="tasks-search-input" />
        </div>
        <NativeSelect value={filter.client} onChange={(e) => setFilter({ ...filter, client: e.target.value })} className="md:w-52" data-testid="tasks-client-filter">
          <option value="">Tutti i clienti</option>
          {(clients || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </NativeSelect>
        <div className="inline-flex rounded-xl bg-slate-200/60 p-1">
          {[["tutti", "Tutti"], ["miei", "I miei"], ["liberi", "Da prendere"]].map(([k, l]) => (
            <button key={k} onClick={() => setFilter({ ...filter, scope: k })} data-testid={`tasks-scope-${k}`}
              className={cn("rounded-lg px-3 py-1.5 text-sm font-semibold", filter.scope === k ? "bg-white shadow-sm" : "text-slate-500")}>{l}</button>
          ))}
        </div>
        <button type="button" onClick={() => setShowDone((v) => !v)} aria-pressed={showDone} data-testid="tasks-show-done"
          className={cn("inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-sm font-semibold transition-colors",
            showDone ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-slate-200 bg-white text-slate-500 hover:text-slate-700")}>
          <CheckCircle2 className="h-4 w-4" />Completati ultimi 7 giorni
        </button>
      </div>
      {loading && !openTasks ? <Loading /> : (
        <div className={cn("grid grid-cols-1 gap-4 md:grid-cols-2", showDone ? "xl:grid-cols-4" : "xl:grid-cols-3")}>
          {TASK_STATUSES.filter((s) => showDone || s.key !== "completato").map((s) => {
            const col = visible.filter((t) => t.status === s.key);
            return (
              <div key={s.key} onDragOver={(e) => { e.preventDefault(); setOver(s.key); }} onDragLeave={() => setOver(null)} onDrop={drop(s.key)}
                data-testid={`kanban-column-${s.key.replace("_", "-")}`}
                className={cn("flex min-h-[520px] flex-col rounded-2xl bg-slate-100/70 p-3 transition-colors", over === s.key && "bg-accent-50 ring-2 ring-accent-300")}>
                <div className="mb-3 flex items-center justify-between px-1">
                  <span className="flex items-center gap-2 text-sm font-bold text-slate-700"><span className={cn("h-2 w-2 rounded-full", s.bar)} />{s.label}</span>
                  <span className="font-num rounded-md bg-white px-2 py-0.5 text-xs font-bold text-slate-500" data-testid={`kanban-count-${s.key}`}>{col.length}</span>
                </div>
                <div className="space-y-2">
                  {col.map((t) => <TaskCard key={t.id} t={t} me={user} isAdmin={isAdmin} onClaim={claim} onRelease={release} onMove={move} onComplete={(task) => setDialog({ open: true, task, complete: true })} onEdit={(task) => setDialog({ open: true, task, complete: false, singleJob: false })} />)}
                  {col.length === 0 && <p className="py-8 text-center text-xs text-slate-400">Nessun task</p>}
                </div>
              </div>
            );
          })}
        </div>
      )}
      <JobDialog open={dialog.open && !dialog.complete} onOpenChange={(o) => setDialog((d) => ({ ...d, open: o }))} taskId={dialog.task?.id || null} clients={clients || []} users={users || []} onSaved={reload} />
      <CompleteTaskDialog task={dialog.task} open={dialog.open && dialog.complete} onOpenChange={(o) => setDialog((d) => ({ ...d, open: o }))} users={users || []} onCompleted={reload} />
    </div>
  );
}
