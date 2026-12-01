import { useEffect, useMemo, useState } from "react";
import {
  addDays, addMonths, addWeeks, eachDayOfInterval, endOfMonth, endOfWeek, format, isSameDay, isSameMonth, isToday, startOfMonth, startOfWeek,
} from "date-fns";
import { it } from "date-fns/locale";
import { AlarmClock, Check, CheckCircle2, ChevronLeft, ChevronRight, Plus, RefreshCw, Users } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Chip, NativeSelect, PageHeader } from "@/components/common";
import JobDialog, { publishDefault } from "@/pages/JobDialog";
import LeadFormDialog from "@/pages/LeadFormDialog";
import { useAuth } from "@/context/AuthContext";
import { api, errMsg, qs, useApi } from "@/lib/api";
import { billingLabel, CATEGORIES, categoryOf, CONTENT_TYPES, fmtDate, fmtTime, JOB_TYPES, MEETING_STYLE, parseDate, todayISO } from "@/lib/constants";
import { cn } from "@/lib/utils";
import { useUrlParam } from "@/lib/useUrlParam";
import { useAccent } from "@/lib/accent";

const WEEKDAYS = ["Lun", "Mar", "Mer", "Gio", "Ven", "Sab", "Dom"];

function PostPill({ p, onClick, full, draggable, moving }) {
  const ct = CONTENT_TYPES[p.content_type];
  const delivered = p.status === "consegnato";
  const accent = useAccent();
  const color = p.client_color || accent;
  const tip = [p.client_name, `${ct.label}${p.content_type === "sessione" ? "" : ""}`, p.title, `${fmtDate(p.scheduled_at)} ${fmtTime(p.scheduled_at)}`,
    p.billing_mode ? billingLabel(p.billing_mode, p.price) : null,
    p.due_date && p.due_date !== p.scheduled_at.slice(0, 10) ? `Scadenza lavoro ${fmtDate(p.due_date)}` : null,
    delivered ? "Consegnato" : null, p.assignee_name ? `Assegnato a ${p.assignee_name}` : null, draggable ? "Trascina su un altro giorno per spostare la pubblicazione" : null]
    .filter(Boolean).join(" · ");
  return (
    <button onClick={(e) => { e.stopPropagation(); onClick(p); }} data-testid={`calendar-post-${p.id}`} data-category={categoryOf(p.content_type)} data-delivered={delivered || undefined}
      draggable={draggable}
      onDragStart={(e) => { e.dataTransfer.setData("application/x-smm-post", String(p.id)); e.dataTransfer.effectAllowed = "move"; }}
      title={tip}
      // Svolto/pubblicato: niente colore del cliente, grigio come se fosse disattivato.
      style={delivered ? undefined : { borderLeftColor: color, backgroundColor: `${color}1f` }}
      className={cn("flex w-full items-center gap-1.5 truncate rounded-md border border-l-[3px] px-1.5 py-1 text-left text-[11px] font-medium transition-transform hover:scale-[1.02]",
        delivered ? "border-slate-200 border-l-slate-300 bg-slate-50 text-slate-400" : "border-slate-200 text-slate-800",
        draggable && "cursor-grab active:cursor-grabbing", moving && "animate-pulse")}>
      {delivered
        ? <CheckCircle2 className="h-3 w-3 shrink-0 text-slate-400" aria-label="Consegnato" />
        : <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />}
      <span className="font-num shrink-0">{fmtTime(p.scheduled_at)}</span>
      {p.content_type !== "sessione" && <span className="shrink-0 text-[9px] font-bold uppercase tracking-wider opacity-70">{ct.label}</span>}
      {p.content_type === "sessione" && <span className={cn("shrink-0 rounded px-1 text-[9px] font-bold uppercase tracking-wider", delivered ? "bg-slate-100 text-slate-400" : "bg-emerald-200/70 text-emerald-800")}>Riprese</span>}
      <span className="truncate">{full ? `${p.client_name} · ${p.title}` : p.client_name}</span>
      {p.billing_mode === "extra" && <span className="ml-auto shrink-0 font-num text-[9px] font-bold opacity-70" aria-label="Lavoro extra">€</span>}
    </button>
  );
}

const ABSENCE_LABEL = { ferie: "Ferie", permesso: "Permesso", indisponibile: "Non disp." };

function AbsencePill({ a, full }) {
  return (
    <div onClick={(e) => e.stopPropagation()} title={`${a.user_name}: ${a.kind_label}${a.note ? ` · ${a.note}` : ""}`}
      className="flex w-full items-center gap-1.5 truncate rounded-md border border-dashed border-teal-200 bg-teal-50 px-1.5 py-0.5 text-[11px] font-medium text-teal-700"
      data-testid={`calendar-absence-${a.id}`}>
      <span className="shrink-0 text-[9px] font-bold uppercase tracking-wider opacity-80">{ABSENCE_LABEL[a.kind] || a.kind_label}</span>
      <span className="truncate">{full ? a.user_name : a.user_name.split(" ")[0]}</span>
    </div>
  );
}

function MeetingPill({ m, onClick, full }) {
  return (
    <button onClick={(e) => { e.stopPropagation(); onClick(m); }} data-testid={`calendar-meeting-${m.id}`}
      title={[m.name, m.contact_name, `${fmtDate(m.meeting_at)} ${fmtTime(m.meeting_at)}`, m.location].filter(Boolean).join(" · ")}
      className={cn("flex w-full items-center gap-1.5 truncate rounded-md border px-1.5 py-1 text-left text-[11px] font-medium transition-transform hover:scale-[1.02]", MEETING_STYLE.chip)}>
      <Users className="h-3 w-3 shrink-0" />
      <span className="font-num shrink-0">{fmtTime(m.meeting_at)}</span>
      <span className="shrink-0 rounded bg-white/20 px-1 text-[9px] font-bold uppercase tracking-wider">Meeting</span>
      <span className="truncate">{full ? `${m.name}${m.contact_name ? ` · ${m.contact_name}` : ""}` : m.name}</span>
    </button>
  );
}

/** Scadenza di un lavoro: icona orologio, bordo tratteggiato; in ritardo in rosso, completata con la spunta. */
function DeadlinePill({ task, onClick, full, draggable }) {
  const title = task.post_title || task.title || "Lavoro";
  const done = task.status === "completato";
  const late = !done && task.due_date < todayISO();
  const type = JOB_TYPES[task.category_service] || null;
  const tip = ["Scadenza lavoro", task.client_name, type, title, fmtDate(task.due_date),
    task.publish_at ? `Pubblicazione ${fmtDate(task.publish_at)} ${fmtTime(task.publish_at)}` : null,
    done ? "Completato" : late ? "In ritardo" : null, task.assignee_name ? `Assegnato a ${task.assignee_name}` : null,
    draggable ? "Trascina su un altro giorno per spostare la scadenza" : null].filter(Boolean).join(" · ");
  return (
    <button type="button" onClick={(e) => { e.stopPropagation(); onClick(task); }} title={tip} data-done={done || undefined} data-late={late || undefined}
      draggable={draggable}
      onDragStart={(e) => { e.dataTransfer.setData("application/x-smm-due", String(task.id)); e.dataTransfer.effectAllowed = "move"; }}
      style={{ borderLeftStyle: "solid", ...(task.client_color && !done && !late ? { borderLeftColor: task.client_color } : {}) }}
      className={cn("flex w-full items-center gap-1 truncate rounded-md border border-dashed border-l-[3px] px-1.5 py-1 text-left text-[11px] transition-transform hover:scale-[1.02]",
        done ? "border-slate-200 border-l-slate-300 bg-slate-50 text-slate-400"
          : late ? "border-rose-200 border-l-rose-500 bg-rose-50 font-semibold text-rose-700"
          : "border-slate-300 bg-white text-slate-700",
        draggable && "cursor-grab active:cursor-grabbing")} data-testid={`calendar-due-${task.id}`}>
      {done ? <CheckCircle2 className="h-3 w-3 shrink-0" aria-label="Completato" /> : <AlarmClock className="h-3 w-3 shrink-0" aria-label="Scadenza" />}
      <span className="shrink-0 text-[9px] font-bold uppercase tracking-wider opacity-70">Scade</span>
      <span className="truncate">{full ? `${task.client_name ? `${task.client_name} · ` : ""}${title}` : task.client_name || title}</span>
    </button>
  );
}

function GoogleBadge() {
  const { data, reload } = useApi("/integrations/google");
  const [busy, setBusy] = useState(false);
  if (!data) return null;
  const sync = async () => {
    setBusy(true);
    try {
      const r = await api.post("/integrations/google/sync");
      toast.success(`Sincronizzato: ${r.data.pushed} inviati, ${r.data.pulled} aggiornati da Google`);
      reload();
      window.dispatchEvent(new Event("posts:reload"));
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return data.connected ? (
    <Button variant="outline" onClick={sync} disabled={busy} data-testid="google-sync-button">
      <RefreshCw className={cn("mr-2 h-4 w-4", busy && "animate-spin")} />Sincronizza Google
    </Button>
  ) : (
    <Chip className="border-slate-200 bg-white text-slate-500" testId="google-sync-status">Google Calendar non collegato</Chip>
  );
}

export default function CalendarPage() {
  const { isAdmin } = useAuth();
  const [cursor, setCursor] = useState(new Date());
  useUrlParam("date", (v) => { const d = parseDate(v); if (!Number.isNaN(d.getTime())) setCursor(d); });
  const [view, setView] = useState("month");
  const [clientId, setClientId] = useState("");
  const [hiddenCats, setHiddenCats] = useState([]);
  const [typeSel, setTypeSel] = useState("");
  const [showDeadlines, setShowDeadlines] = useState(true);
  const [dialog, setDialog] = useState({ open: false, taskId: null, post: null, publish: null });
  const [leadDialog, setLeadDialog] = useState({ open: false, lead: null, date: null });
  const { data: clients } = useApi("/clients/basic");
  const { data: users } = useApi("/users/basic");

  const range = useMemo(() => view === "month"
    ? { start: startOfWeek(startOfMonth(cursor), { weekStartsOn: 1 }), end: endOfWeek(endOfMonth(cursor), { weekStartsOn: 1 }) }
    : { start: startOfWeek(cursor, { weekStartsOn: 1 }), end: endOfWeek(cursor, { weekStartsOn: 1 }) }, [cursor, view]);
  const days = eachDayOfInterval(range);
  const showCat = (k) => !hiddenCats.includes(k);
  const showMeetings = isAdmin && !clientId && showCat("meeting");
  const startISO = format(range.start, "yyyy-MM-dd");
  const endISO = format(range.end, "yyyy-MM-dd");
  const path = `/posts${qs({ start: startISO, end: endISO, client_id: clientId, content_type: typeSel })}`;
  const { data: posts, reload, setData: setPosts } = useApi(path);
  // Scadenze dei lavori nel periodo visibile (anche quelle completate, mostrate con la spunta).
  const { data: tasks, reload: reloadTasks, setData: setTasks } = useApi(`/tasks${qs({ client_id: clientId, due_from: startISO, due_to: endISO })}`);
  const { data: meetings, reload: reloadMeetings } = useApi(isAdmin ? `/leads?start=${startISO}&end=${endISO}` : null);
  const { data: absences } = useApi(`/absences?start=${startISO}&end=${endISO}`);

  useEffect(() => {
    const h = () => { reload(); reloadTasks(); if (isAdmin) reloadMeetings(); };
    window.addEventListener("posts:reload", h);
    window.addEventListener("jobs:reload", h);
    return () => { window.removeEventListener("posts:reload", h); window.removeEventListener("jobs:reload", h); };
  }, [reload, reloadTasks, reloadMeetings, isAdmin]);

  const byDay = (d) => [
    ...(absences || []).filter((a) => { const day = format(d, "yyyy-MM-dd"); return a.start_date <= day && a.end_date >= day; })
      .map((a) => ({ kind: "absence", at: "0000", item: a })),
    ...(posts || []).filter((p) => showCat(categoryOf(p.content_type)) && isSameDay(parseDate(p.scheduled_at), d)).map((p) => ({ kind: "post", at: p.scheduled_at, item: p })),
    ...(showMeetings ? (meetings || []).filter((m) => m.meeting_at && isSameDay(parseDate(m.meeting_at), d)).map((m) => ({ kind: "meeting", at: m.meeting_at, item: m })) : []),
    // Scadenze dei lavori. Un lavoro con pubblicazione lo stesso giorno della scadenza compare una volta sola
    // (come contenuto); se i giorni sono diversi compare anche come scadenza.
    ...(showDeadlines ? (tasks || []).filter((t) => t.due_date && isSameDay(parseDate(t.due_date), d)
      && !(t.post_id && t.publish_at && t.publish_at.slice(0, 10) === t.due_date)
      && (!typeSel || t.category_service === typeSel)).map((t) => ({ kind: "task", at: `${t.due_date}T00:00:00`, item: t })) : []),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const openMeeting = (m) => setLeadDialog({ open: true, lead: m, date: null });
  const move = (dir) => setCursor((c) => (view === "month" ? addMonths(c, dir) : addWeeks(c, dir)));
  const toggleCat = (k) => setHiddenCats((t) => (t.includes(k) ? t.filter((x) => x !== k) : [...t, k]));
  const openNew = (d) => isAdmin && setDialog({ open: true, taskId: null, post: null, publish: publishDefault(d) });
  const openPost = (p) => setDialog({ open: true, taskId: p.task_id || null, post: p, publish: null });
  const openDeadline = (t) => setDialog({ open: true, taskId: t.id, post: null, publish: null });
  const [dropDay, setDropDay] = useState(null);
  const [movingId, setMovingId] = useState(null);
  const dropOn = async (e, d) => {
    e.preventDefault();
    setDropDay(null);
    const dueId = Number(e.dataTransfer.getData("application/x-smm-due"));
    if (dueId) return moveDeadline(dueId, d);
    const id = Number(e.dataTransfer.getData("application/x-smm-post"));
    const p = (posts || []).find((x) => x.id === id);
    if (!p) return;
    const newDate = format(d, "yyyy-MM-dd");
    if (p.scheduled_at.slice(0, 10) === newDate) return;
    // Spostamento immediato a schermo; se il server o Google rifiutano si torna indietro.
    const previous = posts;
    setPosts((list) => list.map((x) => (x.id === id ? { ...x, scheduled_at: `${newDate}${x.scheduled_at.slice(10)}` } : x)));
    setMovingId(id);
    try {
      const { data: moved } = await api.post(`/posts/${id}/move`, { date: newDate });
      setPosts((list) => list.map((x) => (x.id === id ? { ...x, ...moved } : x)));
      toast.success(`Spostato a ${format(d, "EEEE d MMMM", { locale: it })}${moved.google_updated ? " · Google Calendar aggiornato" : ""}`);
      reloadTasks();
    } catch (err) {
      setPosts(previous);
      toast.error(`Spostamento annullato: ${errMsg(err)}`);
    } finally {
      setMovingId(null);
    }
  };

  // Trascinare una scadenza cambia solo la scadenza del lavoro (la pubblicazione resta).
  const moveDeadline = async (id, d) => {
    const t = (tasks || []).find((x) => x.id === id);
    const newDate = format(d, "yyyy-MM-dd");
    if (!t || t.due_date === newDate) return;
    const previous = tasks;
    setTasks((list) => list.map((x) => (x.id === id ? { ...x, due_date: newDate } : x)));
    try {
      await api.put(`/jobs/${id}`, { due_date: newDate });
      toast.success(`Scadenza spostata a ${format(d, "EEEE d MMMM", { locale: it })}`);
      reload();
      reloadTasks();
    } catch (err) {
      setTasks(previous);
      toast.error(`Spostamento annullato: ${errMsg(err)}`);
    }
  };

  const title = view === "month"
    ? format(cursor, "LLLL yyyy", { locale: it })
    : `${format(range.start, "d MMM", { locale: it })} – ${format(range.end, "d MMM yyyy", { locale: it })}`;

  return (
    <div data-testid="calendar-page">
      <PageHeader eyebrow="Piano editoriale" title="Calendario" subtitle="Contenuti e scadenze dei lavori di tutti i clienti, un colore per cliente."
        actions={<>
          {isAdmin && <GoogleBadge />}
          {isAdmin && <Button variant="outline" onClick={() => setLeadDialog({ open: true, lead: null, date: format(new Date(), "yyyy-MM-dd") })} data-testid="add-meeting-button"><Users className="mr-2 h-4 w-4" />Nuovo meeting</Button>}
          {isAdmin && <Button onClick={() => openNew(new Date())} className="rounded-xl bg-accent-600 hover:bg-accent-700" data-testid="add-post-button"><Plus className="mr-2 h-4 w-4" />Nuovo contenuto</Button>}
        </>} />
      <div className="mb-4 flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
        <div className="flex items-center gap-2">
          <Button variant="outline" size="icon" onClick={() => move(-1)} data-testid="calendar-prev"><ChevronLeft className="h-4 w-4" /></Button>
          <Button variant="outline" size="icon" onClick={() => move(1)} data-testid="calendar-next"><ChevronRight className="h-4 w-4" /></Button>
          <Button variant="ghost" onClick={() => setCursor(new Date())} data-testid="calendar-today">Oggi</Button>
          <h2 className="ml-2 text-xl font-bold capitalize" data-testid="calendar-title">{title}</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <NativeSelect value={clientId} onChange={(e) => setClientId(e.target.value)} className="w-48" data-testid="calendar-client-filter">
            <option value="">Tutti i clienti</option>
            {(clients || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </NativeSelect>
          <div className="inline-flex rounded-xl bg-slate-200/60 p-1">
            {[["month", "Mese"], ["week", "Settimana"]].map(([k, l]) => (
              <button key={k} onClick={() => setView(k)} data-testid={`calendar-view-${k}`}
                className={cn("rounded-lg px-3 py-1.5 text-sm font-semibold", view === k ? "bg-white shadow-sm" : "text-slate-500")}>{l}</button>
            ))}
          </div>
        </div>
      </div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {Object.entries(CATEGORIES).filter(([k]) => isAdmin || k !== "meeting").map(([k, t]) => {
          const on = showCat(k);
          return (
            <button key={k} type="button" onClick={() => toggleCat(k)} aria-pressed={on} data-testid={`calendar-category-filter-${k}`}
              title={on ? "Clic per nascondere" : "Clic per mostrare"}
              className={cn("inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold shadow-sm transition-colors",
                on ? "border-accent-600 bg-accent-600 text-accent-foreground hover:bg-accent-700" : "border-slate-200 bg-white text-slate-400 line-through decoration-slate-300 hover:text-slate-600")}>
              {on ? <Check className="h-3.5 w-3.5" /> : <span className={cn("h-2.5 w-2.5 rounded-full opacity-50", t.dot)} />}{t.label}
            </button>
          );
        })}
        <NativeSelect value={typeSel} onChange={(e) => setTypeSel(e.target.value)} className="h-8 w-52 text-xs" data-testid="calendar-type-select">
          <option value="">Tutte le tipologie</option>
          {Object.entries(CONTENT_TYPES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </NativeSelect>
        <button type="button" onClick={() => setShowDeadlines((v) => !v)} aria-pressed={showDeadlines} data-testid="calendar-filter-deadlines"
          title={showDeadlines ? "Clic per nascondere le scadenze dei lavori" : "Clic per mostrare le scadenze dei lavori"}
          className={cn("inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold shadow-sm transition-colors",
            showDeadlines ? "border-accent-600 bg-accent-600 text-accent-foreground hover:bg-accent-700" : "border-slate-200 bg-white text-slate-400 line-through decoration-slate-300 hover:text-slate-600")}>
          {showDeadlines ? <Check className="h-3.5 w-3.5" /> : <AlarmClock className="h-3.5 w-3.5 opacity-50" />}Scadenze
        </button>
        {(hiddenCats.length > 0 || typeSel || !showDeadlines) && <button onClick={() => { setHiddenCats([]); setTypeSel(""); setShowDeadlines(true); }} className="text-xs font-semibold text-accent-600" data-testid="calendar-clear-types">Azzera filtri</button>}
      </div>
      <div className="overflow-x-auto rounded-2xl border border-slate-200/80 bg-white shadow-sm">
        <div className="grid min-w-[760px] grid-cols-7 border-b border-slate-100 bg-slate-50/60">
          {WEEKDAYS.map((d, i) => <div key={d} className="px-3 py-2 text-xs font-semibold uppercase tracking-wider text-slate-500">{view === "week" ? `${d} ${format(addDays(range.start, i), "d")}` : d}</div>)}
        </div>
        <div className="grid min-w-[760px] grid-cols-7" data-testid={`calendar-grid-${view}`}>
          {days.map((d) => {
            const items = byDay(d);
            const limit = view === "month" ? 3 : 50;
            return (
              <div key={d.toISOString()} onClick={() => openNew(d)} data-testid={`calendar-day-${format(d, "yyyy-MM-dd")}`}
                onDragOver={isAdmin ? (e) => { if (e.dataTransfer.types.includes("application/x-smm-post") || e.dataTransfer.types.includes("application/x-smm-due")) { e.preventDefault(); setDropDay(d.toISOString()); } } : undefined}
                onDragLeave={isAdmin ? () => setDropDay((x) => (x === d.toISOString() ? null : x)) : undefined}
                onDrop={isAdmin ? (e) => dropOn(e, d) : undefined}
                className={cn("group border-b border-r border-slate-100 p-1.5 transition-colors", view === "month" ? "min-h-[118px]" : "min-h-[420px]",
                  isAdmin && "cursor-pointer hover:bg-accent-50/40", view === "month" && !isSameMonth(d, cursor) && "bg-slate-50/70",
                  dropDay === d.toISOString() && "bg-accent-50 ring-2 ring-inset ring-accent-300")}>
                {view === "month" && (
                  <span className={cn("font-num mb-1 inline-flex h-6 w-6 items-center justify-center rounded-full text-xs", isToday(d) ? "bg-accent-600 font-bold text-accent-foreground" : isSameMonth(d, cursor) ? "text-slate-700" : "text-slate-300")}>{format(d, "d")}</span>
                )}
                {view === "week" && isToday(d) && <span className="mb-1 block text-[10px] font-bold uppercase text-accent-600">Oggi</span>}
                <div className="space-y-1">
                  {items.slice(0, limit).map((e) => e.kind === "post"
                    ? <PostPill key={`p${e.item.id}`} p={e.item} onClick={openPost} full={view === "week"} draggable={isAdmin} moving={movingId === e.item.id} />
                    : e.kind === "absence" ? <AbsencePill key={`a${e.item.id}`} a={e.item} full={view === "week"} />
                    : e.kind === "meeting" ? <MeetingPill key={`m${e.item.id}`} m={e.item} onClick={openMeeting} full={view === "week"} /> : <DeadlinePill key={`t${e.item.id}`} task={e.item} onClick={openDeadline} full={view === "week"} draggable={isAdmin} />)}
                  {items.length > limit && <p className="px-1 text-[11px] font-semibold text-slate-500">+{items.length - limit} altri</p>}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <JobDialog open={dialog.open} onOpenChange={(o) => setDialog((s) => ({ ...s, open: o }))} taskId={dialog.taskId} post={dialog.post}
        defaultPublish={dialog.publish} clients={clients || []} users={users || []} onSaved={() => { reload(); reloadTasks(); }} />
      {isAdmin && <LeadFormDialog open={leadDialog.open} onOpenChange={(o) => setLeadDialog((s) => ({ ...s, open: o }))} lead={leadDialog.lead} defaultDate={leadDialog.date} onSaved={reloadMeetings} />}
    </div>
  );
}
