import { useEffect, useMemo, useRef, useState } from "react";
import { format } from "date-fns";
import { AlarmClock, CalendarDays, Check, Clapperboard, Gift, Loader2, Receipt, Ticket, Trash2, X } from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import CaptionFields from "@/components/CaptionFields";
import { Chip, ConfirmDialog, Field, NativeSelect } from "@/components/common";
import CompleteTaskDialog from "@/pages/CompleteTaskDialog";
import { useAuth } from "@/context/AuthContext";
import { api, errMsg } from "@/lib/api";
import {
  BILLING_MODES, computeFinalPrice, eur, fmtDate, fmtDayMonth, fmtTime, isCalendarType, JOB_TYPES, PRIORITY, TASK_STATUSES,
} from "@/lib/constants";
import { cn } from "@/lib/utils";

const EMPTY = {
  client_id: "", category: "reel", title: "", description: "", publish_at: "", due_date: "", assignee_id: "",
  priority: "media", status: "da_fare", billing_mode: "", price: "", discount_type: "", discount_value: "",
  duration_minutes: 60, caption: "", hashtags: "",
};

/** Crediti del tipo di lavoro nel pacchetto del cliente (null se il pacchetto non lo prevede). */
function usageFor(client, category) {
  return (client?.usage || []).find((u) => u.type === category) || null;
}

export function ShotListLink({ postId, category }) {
  if (!postId || category !== "sessione") return null;
  return (
    <Link to={`/sessioni/${postId}`} className="inline-flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-800 hover:bg-amber-100" data-testid="open-shotlist">
      <Clapperboard className="h-4 w-4" />Apri la shot list
    </Link>
  );
}

function BillingOption({ mode, current, disabled, onSelect, icon: Icon, title, children, testId }) {
  const on = current === mode;
  return (
    <button type="button" disabled={disabled} onClick={() => onSelect(mode)} aria-pressed={on} data-testid={testId}
      className={cn("flex w-full items-start gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors",
        on ? "border-accent-600 bg-accent-50 ring-1 ring-accent-600" : "border-slate-200 bg-white hover:bg-slate-50",
        disabled && "cursor-not-allowed opacity-50 hover:bg-white")}>
      <span className={cn("mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border",
        on ? "border-accent-600 bg-accent-600 text-accent-foreground" : "border-slate-300")}>
        {on && <Check className="h-3 w-3" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-800"><Icon className="h-4 w-4 text-slate-500" />{title}</span>
        <span className="mt-0.5 block text-xs text-slate-500">{children}</span>
      </span>
    </button>
  );
}

/**
 * Finestra unica "Lavoro" (Calendario, Bacheca, scheda cliente).
 * - taskId: lavoro esistente; post: contenuto cliccato nel calendario (con o senza task);
 * - defaultPublish ("yyyy-MM-ddTHH:mm"): nuovo lavoro dal calendario; defaultDue: nuova scadenza;
 * - clientId: cliente preselezionato (scheda cliente).
 */
export default function JobDialog({ open, onOpenChange, taskId, post, defaultPublish, defaultDue, clientId, clients, users, onSaved }) {
  const { user, isAdmin } = useAuth();
  const [job, setJob] = useState(null);
  const [loadingJob, setLoadingJob] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [freshClients, setFreshClients] = useState(null);
  const [exhausted, setExhausted] = useState(null); // risposta 409 del server
  const billingTouched = useRef(false);
  const priceTouched = useRef(false);
  const existingId = taskId || post?.task_id || null;

  // Crediti sempre aggiornati: la lista dei clienti viene ricaricata a ogni apertura.
  useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    api.get("/clients/basic").then(({ data }) => alive && setFreshClients(data)).catch(() => {});
    return () => { alive = false; };
  }, [open]);

  // Caricamento del lavoro (o creazione del task per un contenuto dei dati precedenti che non lo aveva).
  useEffect(() => {
    if (!open) return undefined;
    setExhausted(null);
    setCompleting(false);
    billingTouched.current = false;
    priceTouched.current = false;
    if (!existingId && !post) {
      setJob(null);
      setForm({ ...EMPTY, client_id: clientId || "", publish_at: defaultPublish || "", due_date: defaultDue || "" });
      return undefined;
    }
    let alive = true;
    setLoadingJob(true);
    // Contenuto dei dati precedenti senza task: l'amministratore lo trasforma in lavoro, gli altri lo vedono e basta.
    const req = existingId ? api.get(`/jobs/${existingId}`) : isAdmin ? api.post(`/jobs/from-post/${post.id}`)
      : Promise.resolve({ data: { id: null, post_id: post.id, client_id: post.client_id, client_name: post.client_name,
          category: post.content_type, title: post.title, description: post.description, publish_at: post.scheduled_at,
          billing_mode: "incluso", status: post.status === "consegnato" ? "completato" : "da_fare" } });
    req.then(({ data }) => {
      if (!alive) return;
      setJob(data);
      billingTouched.current = true;
      priceTouched.current = true;
      setForm({
        ...EMPTY,
        client_id: data.client_id ?? "", category: data.category || "altro", title: data.title || "",
        description: data.description || "", publish_at: data.publish_at ? data.publish_at.slice(0, 16) : "",
        due_date: data.due_date || "", assignee_id: data.assignee_id ?? "", priority: data.priority || "media",
        status: data.status || "da_fare", billing_mode: data.billing_mode || "gratuito",
        price: data.billing_mode === "extra" ? (data.list_price ?? data.price ?? "") : "",
        discount_type: data.discount_type || "", discount_value: data.discount_type ? data.discount_value : "",
        duration_minutes: data.duration_minutes || 60, caption: data.caption || "", hashtags: data.hashtags || "",
      });
    }).catch((e) => { if (alive) { toast.error(errMsg(e)); onOpenChange(false); } })
      .finally(() => alive && setLoadingJob(false));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, existingId, post?.id, defaultPublish, defaultDue, clientId, isAdmin]);

  const clientList = useMemo(() => {
    const list = [...(freshClients || clients || [])];
    for (const c of clients || []) if (!list.some((x) => x.id === c.id)) list.push(c);
    if (job?.client_id && !list.some((x) => x.id === job.client_id)) list.push({ id: job.client_id, name: job.client_name });
    return list;
  }, [freshClients, clients, job]);
  const client = clientList.find((c) => String(c.id) === String(form.client_id));
  const usage = usageFor(client, form.category);
  const includedAllowed = Boolean(usage);
  // Il credito di questo lavoro è già nel conteggio: non lo blocca.
  // (vale anche per i lavori "incluso" dei dati precedenti di tipi fuori pacchetto: restano come sono).
  const ownCredit = Boolean(job && job.billing_mode === "incluso" && String(job.client_id) === String(form.client_id) && job.category === form.category);
  const creditsOut = Boolean(usage && usage.remaining <= 0 && !ownCredit);
  const includedSelectable = includedAllowed || ownCredit;
  const calendarType = isCalendarType(form.category);
  const canPublish = isAdmin;
  const readOnly = Boolean(job) && !isAdmin && (Boolean(job.post_id) || !(job.assignee_id === user.id || job.created_by === user.id));
  const done = job?.status === "completato";

  // Fatturazione di partenza: incluso se il pacchetto lo prevede e ci sono crediti, altrimenti lavoro extra.
  useEffect(() => {
    if (!open || loadingJob) return;
    setForm((f) => {
      if (f.billing_mode === "incluso" && !includedSelectable) return { ...f, billing_mode: "extra" };
      if (billingTouched.current && f.billing_mode) return f;
      const mode = includedAllowed && !creditsOut ? "incluso" : "extra";
      return f.billing_mode === mode ? f : { ...f, billing_mode: mode };
    });
  }, [open, loadingJob, includedAllowed, includedSelectable, creditsOut, form.client_id, form.category]);

  // Listino personalizzato del cliente: precompila il prezzo del lavoro extra finché non viene scritto a mano.
  useEffect(() => {
    if (!open || job || priceTouched.current || form.billing_mode !== "extra" || !form.client_id || !form.category) return undefined;
    let alive = true;
    api.get("/price-list/suggest", { params: { client_id: form.client_id, category_service: form.category } })
      .then(({ data }) => { if (alive && !priceTouched.current && data.price != null) setForm((f) => ({ ...f, price: data.price, fromPriceList: true })); })
      .catch(() => {});
    return () => { alive = false; };
  }, [open, job, form.billing_mode, form.client_id, form.category]);

  // Avviso se l'assegnatario è in ferie o non disponibile il giorno della scadenza.
  const [awayWarning, setAwayWarning] = useState("");
  const dueEffective = form.due_date || (calendarType && form.publish_at ? form.publish_at.slice(0, 10) : "");
  useEffect(() => {
    if (!open || !form.assignee_id || !dueEffective) { setAwayWarning(""); return undefined; }
    let alive = true;
    api.get("/absences/check", { params: { user_id: form.assignee_id, start: dueEffective, end: dueEffective } })
      .then(({ data }) => {
        if (!alive) return;
        const x = data[0];
        setAwayWarning(x ? `${x.user_name} è assente (${x.kind_label.toLowerCase()}${x.start_date === x.end_date ? ` il ${fmtDate(x.start_date)}` : ` dal ${fmtDate(x.start_date)} al ${fmtDate(x.end_date)}`}).` : "");
      })
      .catch(() => alive && setAwayWarning(""));
    return () => { alive = false; };
  }, [open, form.assignee_id, dueEffective]);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const setPrice = (k) => (e) => { priceTouched.current = true; setForm((f) => ({ ...f, [k]: e.target.value, fromPriceList: false })); };
  const chooseBilling = (mode) => { billingTouched.current = true; setExhausted(null); setForm((f) => ({ ...f, billing_mode: mode })); };

  const finalPrice = computeFinalPrice(form.price, form.discount_type, form.discount_value);
  const discountError = form.discount_type === "percent" && Number(form.discount_value) > 100
    ? "Lo sconto non può superare il 100%"
    : form.discount_type === "amount" && Number(form.discount_value) > (Number(form.price) || 0)
    ? "Lo sconto non può superare il prezzo di listino" : "";
  const publishAt = calendarType ? form.publish_at : "";
  const typeLabel = JOB_TYPES[form.category] || form.category;

  const summary = (() => {
    const due = form.due_date || (publishAt ? publishAt.slice(0, 10) : "");
    const parts = [];
    if (publishAt) {
      parts.push(`Comparirà nel calendario il ${fmtDayMonth(publishAt)} alle ${fmtTime(publishAt)} e nella bacheca ${due ? `con scadenza ${fmtDayMonth(due)}` : "senza scadenza"}`);
    } else {
      parts.push(due ? `Comparirà nella bacheca e nel calendario come scadenza il ${fmtDayMonth(due)}` : "Comparirà solo nella bacheca, senza scadenza");
    }
    if (form.billing_mode === "incluso") parts.push(`Incluso nell'abbonamento (1 credito ${typeLabel})`);
    else if (form.billing_mode === "extra") parts.push(`Lavoro extra ${eur(finalPrice)}`);
    else if (form.billing_mode === "gratuito") parts.push("Senza prezzo");
    return parts.join(" · ");
  })();

  const submit = async (e) => {
    e.preventDefault();
    if (form.billing_mode === "extra") {
      if (discountError) return toast.error(discountError);
      if (!(finalPrice > 0)) return toast.error("Inserisci il prezzo del lavoro extra");
    }
    setSaving(true);
    const withPublish = Boolean(calendarType && form.publish_at);
    const body = {
      client_id: Number(form.client_id), category: form.category, title: form.title.trim(),
      description: form.description || null,
      publish_at: withPublish ? form.publish_at : null,
      due_date: form.due_date || null,
      assignee_id: form.assignee_id ? Number(form.assignee_id) : null,
      priority: form.priority, billing_mode: form.billing_mode,
    };
    if (job?.id) body.status = form.status;
    if (withPublish) {
      body.duration_minutes = Number(form.duration_minutes) || 60;
      body.caption = form.caption || "";
      body.hashtags = form.hashtags || "";
    }
    if (form.billing_mode === "extra") {
      body.price = Number(form.price) || 0;
      body.discount_type = form.discount_type && Number(form.discount_value) > 0 ? form.discount_type : null;
      body.discount_value = body.discount_type ? Number(form.discount_value) : 0;
    }
    try {
      const { data: saved } = job ? await api.put(`/jobs/${job.id}`, body) : await api.post("/jobs", body);
      toast.success(job ? "Lavoro aggiornato" : saved.post_id ? "Lavoro creato e messo in calendario" : "Lavoro creato");
      if (saved?.availability_warning) toast.warning(saved.availability_warning, { duration: 8000 });
      window.dispatchEvent(new Event("jobs:reload"));
      await onSaved?.();
      onOpenChange(false);
    } catch (err) {
      const d = err.response?.data?.detail;
      if (err.response?.status === 409 && d?.code === "credits_exhausted") {
        // Crediti finiti: si passa a "Lavoro extra" e si chiede il prezzo (niente "inserisci comunque").
        setExhausted(d);
        billingTouched.current = true;
        setForm((f) => ({ ...f, billing_mode: "extra" }));
        toast.warning(`Crediti ${typeLabel} esauriti (${d.used}/${d.limit}): inserisci il prezzo del lavoro extra`, { duration: 8000 });
      } else toast.error(errMsg(err));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    try {
      await api.delete(`/jobs/${job.id}`);
      toast.success("Lavoro eliminato");
      window.dispatchEvent(new Event("jobs:reload"));
      await onSaved?.();
      onOpenChange(false);
    } catch (err) {
      toast.error(errMsg(err));
    }
  };

  const canDelete = job?.id && (isAdmin || (job.created_by === user.id && !job.post_id));
  const title = readOnly ? "Dettaglio lavoro" : job ? "Modifica lavoro" : "Nuovo lavoro";
  const statuses = TASK_STATUSES.filter((s) => s.key !== "completato" || done);

  return (
    <>
      <Dialog open={open && !completing} onOpenChange={onOpenChange}>
        <DialogContent className="mx-4 max-h-[90vh] w-[calc(100%-2rem)] max-w-xl overflow-y-auto p-4 sm:p-6" data-testid="job-dialog">
          <DialogHeader>
            <DialogTitle className="flex flex-wrap items-center gap-2">
              {title}
              {job && <Chip className={(BILLING_MODES[job.billing_mode] || BILLING_MODES.gratuito).chip}>{(BILLING_MODES[job.billing_mode] || BILLING_MODES.gratuito).short}</Chip>}
              {done && <Chip className="border-emerald-200 bg-emerald-50 text-emerald-700"><Check className="h-3 w-3" />Completato</Chip>}
            </DialogTitle>
          </DialogHeader>
          {loadingJob ? (
            <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div>
          ) : (
            <form onSubmit={submit} className="space-y-4">
              <fieldset disabled={readOnly} className="space-y-4">
                {clientList.length === 0 && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">Crea prima un cliente.</p>}
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Field label="Cliente *">
                    <NativeSelect required value={form.client_id} onChange={set("client_id")} disabled={readOnly || Boolean(clientId && !job)} data-testid="job-client-select">
                      <option value="">Seleziona cliente</option>
                      {clientList.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </NativeSelect>
                  </Field>
                  <Field label="Tipo *">
                    <NativeSelect required value={form.category} onChange={set("category")} data-testid="job-type-select">
                      {Object.entries(JOB_TYPES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                    </NativeSelect>
                  </Field>
                </div>
                <Field label="Titolo *"><Input required maxLength={200} value={form.title} onChange={set("title")} placeholder="es. Reel nuovo menù autunnale" data-testid="job-title-input" /></Field>
                <Field label="Brief"><Textarea value={form.description} onChange={set("description")} rows={3} data-testid="job-description-input" /></Field>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Field label={form.category === "sessione" ? "Data ripresa" : "Data pubblicazione"}
                    hint={!calendarType ? "Questo tipo non va nel calendario" : !canPublish ? "La programma l'amministratore" : form.publish_at ? "Compare nel calendario" : "Vuota = solo in bacheca"}>
                    <div className="flex gap-1">
                      <Input type="datetime-local" value={calendarType ? form.publish_at : ""} onChange={set("publish_at")}
                        disabled={readOnly || !calendarType || !canPublish} data-testid="job-publish-input" />
                      {calendarType && canPublish && form.publish_at && !readOnly && (
                        <Button type="button" variant="ghost" size="icon" className="shrink-0" title="Togli dal calendario"
                          onClick={() => setForm((f) => ({ ...f, publish_at: "" }))} data-testid="job-publish-clear"><X className="h-4 w-4" /></Button>
                      )}
                    </div>
                  </Field>
                  <Field label="Scadenza lavoro" hint={!form.due_date && publishAt ? `Vuota = giorno di pubblicazione (${fmtDayMonth(publishAt)})` : undefined}>
                    <Input type="date" value={form.due_date} onChange={set("due_date")} data-testid="job-due-input" />
                  </Field>
                </div>
                {calendarType && publishAt && (
                  <details className="rounded-xl border border-slate-200 px-3 py-2" open={Boolean(form.caption || form.hashtags)}>
                    <summary className="cursor-pointer text-sm font-semibold text-slate-600">Dettagli del contenuto (durata, didascalia, hashtag)</summary>
                    <div className="mt-3 space-y-3">
                      <Field label="Durata (min)" className="max-w-[10rem]"><Input type="number" min={5} max={1440} value={form.duration_minutes} onChange={set("duration_minutes")} data-testid="job-duration-input" /></Field>
                      <CaptionFields clientId={form.client_id} caption={form.caption} hashtags={form.hashtags} onChange={(patch) => setForm((f) => ({ ...f, ...patch }))} />
                    </div>
                  </details>
                )}
                <ShotListLink postId={job?.post_id} category={form.category} />

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {isAdmin ? (
                    <Field label="Assegnatario">
                      <NativeSelect value={form.assignee_id} onChange={set("assignee_id")} data-testid="job-assignee-select">
                        <option value="">Non assegnato</option>
                        {(users || []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                      </NativeSelect>
                    </Field>
                  ) : (
                    <label className="flex items-center gap-2 self-end pb-2 text-sm">
                      <input type="checkbox" checked={String(form.assignee_id) === String(user.id)}
                        onChange={(e) => setForm((f) => ({ ...f, assignee_id: e.target.checked ? user.id : "" }))} data-testid="job-assign-me" />Assegna a me
                    </label>
                  )}
                  <div className={cn("grid gap-4", job ? "grid-cols-2" : "grid-cols-1")}>
                    <Field label="Priorità">
                      <NativeSelect value={form.priority} onChange={set("priority")} data-testid="job-priority-select">
                        {Object.entries(PRIORITY).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                      </NativeSelect>
                    </Field>
                    {job && (
                      <Field label="Stato">
                        <NativeSelect value={form.status} onChange={set("status")} data-testid="job-status-select">
                          {statuses.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                        </NativeSelect>
                      </Field>
                    )}
                  </div>
                </div>
                {awayWarning && (
                  <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-800" data-testid="job-away-warning">⚠ {awayWarning} Puoi assegnarlo comunque.</p>
                )}

                <div className="space-y-2" data-testid="job-billing">
                  <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">Fatturazione</span>
                  <div className="grid grid-cols-1 gap-2">
                    <BillingOption mode="incluso" current={form.billing_mode} onSelect={chooseBilling} icon={Ticket} title="Incluso nell'abbonamento"
                      disabled={!includedSelectable || (creditsOut && form.billing_mode !== "incluso")} testId="job-billing-incluso">
                      {!client ? "Scegli il cliente"
                        : !usage && ownCredit ? "Come registrato in precedenza"
                        : !client.usage ? "Il cliente non ha un abbonamento"
                        : !usage ? `${typeLabel} non è nel pacchetto`
                        : `Crediti ${usage.label}: ${usage.remaining}/${usage.limit} rimanenti${ownCredit ? " (questo incluso)" : ""}`}
                    </BillingOption>
                    <BillingOption mode="extra" current={form.billing_mode} onSelect={chooseBilling} icon={Receipt} title="Lavoro extra" testId="job-billing-extra">
                      Ha un prezzo e crea un pagamento, non scala crediti
                    </BillingOption>
                    <BillingOption mode="gratuito" current={form.billing_mode} onSelect={chooseBilling} icon={Gift} title="Senza prezzo" testId="job-billing-gratuito">
                      Nessun pagamento e nessun credito
                    </BillingOption>
                  </div>
                  {(exhausted || (creditsOut && !job && form.billing_mode !== "incluso")) && (
                    <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-medium text-rose-700" data-testid="job-credits-exhausted">
                      Crediti {typeLabel} esauriti ({exhausted ? `${exhausted.used}/${exhausted.limit}` : `${usage.used}/${usage.limit}`}): il lavoro va fatturato come lavoro extra oppure senza prezzo.
                    </p>
                  )}
                  {form.billing_mode === "extra" && (
                    <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 p-3 sm:grid-cols-3" data-testid="job-pricing">
                      <Field label="Prezzo (€) *" hint={form.fromPriceList ? "Dal listino del cliente" : "Entrata da incassare"}>
                        <Input type="number" min={0} step="0.01" required value={form.price} onChange={setPrice("price")} autoFocus={Boolean(exhausted)} data-testid="job-price-input" />
                      </Field>
                      <Field label="Sconto">
                        <div className="flex gap-1">
                          <NativeSelect value={form.discount_type} onChange={setPrice("discount_type")} className="w-20 px-2" data-testid="job-discount-type">
                            <option value="">—</option><option value="percent">%</option><option value="amount">€</option>
                          </NativeSelect>
                          <Input type="number" min={0} step="0.01" disabled={readOnly || !form.discount_type} value={form.discount_value} onChange={setPrice("discount_value")} data-testid="job-discount-value" />
                        </div>
                      </Field>
                      <Field label="Prezzo finale">
                        <div className={cn("flex h-10 items-center rounded-lg border px-3 font-num font-bold", discountError ? "border-rose-200 bg-rose-50 text-rose-700" : "border-slate-200 bg-slate-50 text-slate-900")} data-testid="job-final-price">
                          {eur(finalPrice)}
                        </div>
                      </Field>
                      {discountError && <p className="text-xs font-semibold text-rose-600 sm:col-span-3">{discountError}</p>}
                    </div>
                  )}
                </div>
              </fieldset>

              <p className="flex items-start gap-2 rounded-lg border border-accent-200 bg-accent-50 px-3 py-2 text-sm text-accent-800" data-testid="job-summary">
                {publishAt ? <CalendarDays className="mt-0.5 h-4 w-4 shrink-0" /> : <AlarmClock className="mt-0.5 h-4 w-4 shrink-0" />}
                <span>{summary}</span>
              </p>
              {job?.google_event_id && <p className="text-xs text-emerald-600">Sincronizzato con Google Calendar</p>}

              <DialogFooter className="gap-2 sm:justify-between">
                {canDelete ? (
                  <ConfirmDialog testId="delete-job" title="Eliminare il lavoro?"
                    description="Il lavoro va nel cestino insieme al contenuto del calendario, all'evento Google e ai pagamenti non ancora incassati. Potrai ripristinarlo entro 30 giorni."
                    onConfirm={remove}
                    trigger={<Button type="button" variant="ghost" className="text-rose-600" data-testid="delete-job-button"><Trash2 className="mr-2 h-4 w-4" />Elimina</Button>} />
                ) : <span />}
                <div className="flex flex-wrap justify-end gap-2">
                  {job?.id && !done && (
                    <Button type="button" variant="outline" onClick={() => setCompleting(true)} className="border-emerald-200 text-emerald-700 hover:bg-emerald-50" data-testid="job-complete-button">
                      <Check className="mr-2 h-4 w-4" />Completa
                    </Button>
                  )}
                  {!readOnly && (
                    <Button type="submit" disabled={saving || !clientList.length} className="bg-accent-600 hover:bg-accent-700" data-testid="job-submit">
                      {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{job ? "Salva" : "Crea lavoro"}
                    </Button>
                  )}
                </div>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
      <CompleteTaskDialog task={job} open={open && completing} users={users || []}
        onOpenChange={(o) => { if (!o) setCompleting(false); }}
        onCompleted={async () => { setCompleting(false); onOpenChange(false); window.dispatchEvent(new Event("jobs:reload")); await onSaved?.(); }} />
    </>
  );
}

export const publishDefault = (day) => `${format(day, "yyyy-MM-dd")}T10:00`;
