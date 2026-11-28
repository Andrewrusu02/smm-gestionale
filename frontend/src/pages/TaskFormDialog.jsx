import { useEffect, useRef, useState } from "react";
import { Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmDialog, Field, NativeSelect } from "@/components/common";
import { useAuth } from "@/context/AuthContext";
import { api, errMsg } from "@/lib/api";
import { eur, PRIORITY, TASK_STATUSES } from "@/lib/constants";

export const SERVICE_CATEGORIES = [
  ["reel", "Reel"],
  ["carosello", "Carosello"],
  ["grafica", "Grafica"],
  ["sessione", "Sessione di registrazione"],
  ["copywriting_script", "Copywriting / Script"],
  ["altro", "Altro"],
];
const EMPTY = { title: "", description: "", client_id: "", category_service: "", status: "da_fare", priority: "media", assignee_id: "", start_date: "", due_date: "", price_charged_to_client: "", list_price: "", discount_type: "", discount_value: "", no_price: false };

export function computeFinalPrice(listPrice, discountType, discountValue) {
  const base = Number(listPrice) || 0;
  const value = Number(discountValue) || 0;
  if (discountType === "percent") return Math.max(0, Math.round((base - (base * value) / 100) * 100) / 100);
  if (discountType === "amount") return Math.max(0, Math.round((base - value) * 100) / 100);
  return base;
}

export default function TaskFormDialog({ open, onOpenChange, task, clients, users, clientId, onSaved }) {
  const { user, isAdmin } = useAuth();
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);

  const priceTouched = useRef(false);
  useEffect(() => {
    if (!open) return;
    priceTouched.current = Boolean(task);
    if (task) {
      const f = { ...EMPTY, ...Object.fromEntries(Object.entries(task).map(([k, v]) => [k, v ?? ""])) };
      if (f.list_price === "" && task.price_charged_to_client) f.list_price = task.price_charged_to_client;
      if (!task.discount_type) f.discount_value = "";
      // Lavoro extra salvato senza prezzo (incluso in un accordo).
      f.no_price = !task.subscription_included && !task.post_id && !Number(task.price_charged_to_client);
      setForm(f);
    } else setForm({ ...EMPTY, client_id: clientId || "" });
  }, [open, task, clientId]);

  // Listino personalizzato del cliente: precompila il prezzo finché non viene scritto a mano.
  useEffect(() => {
    if (!open || task || priceTouched.current || !form.client_id || !form.category_service) return undefined;
    let alive = true;
    api.get("/price-list/suggest", { params: { client_id: form.client_id, category_service: form.category_service } })
      .then(({ data }) => {
        if (alive && !priceTouched.current && data.price != null) setForm((f) => ({ ...f, list_price: data.price, fromPriceList: true }));
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [open, task, form.client_id, form.category_service]);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));
  const setPrice = (k) => (e) => { priceTouched.current = true; setForm((f) => ({ ...f, [k]: e.target.value, fromPriceList: false })); };
  const setAssigneeToMe = (e) => setForm((f) => ({ ...f, assignee_id: e.target.checked ? user.id : "" }));
  const canDelete = task && (isAdmin || task.created_by === user.id);
  const selectedClient = (clients || []).find((c) => String(c.id) === String(form.client_id));
  const selectedUsage = selectedClient?.usage?.find((u) => u.type === form.category_service);
  // Un task esistente mantiene la sua natura: il backend non la ricalcola in modifica.
  // Prima, modificando un Lavoro Extra dopo un rinnovo, il prezzo veniva azzerato e il pagamento cancellato.
  const fromCalendar = Boolean(task?.post_id);
  const isIncluded = task
    ? Boolean(task.subscription_included) || fromCalendar
    : Boolean(selectedClient?.active_subscription && selectedUsage?.remaining > 0);

  // Avviso se l'assegnatario è in ferie o non disponibile nel periodo del task.
  const [awayWarning, setAwayWarning] = useState("");
  useEffect(() => {
    const start = form.start_date || form.due_date;
    const end = form.due_date || form.start_date;
    if (!open || !form.assignee_id || !start) { setAwayWarning(""); return undefined; }
    let alive = true;
    const [a, b] = start <= end ? [start, end] : [end, start];
    api.get("/absences/check", { params: { user_id: form.assignee_id, start: a, end: b } })
      .then(({ data }) => {
        if (!alive) return;
        const x = data[0];
        setAwayWarning(x ? `${x.user_name} è assente (${x.kind_label.toLowerCase()}${x.start_date === x.end_date ? ` il ${x.start_date.split("-").reverse().join("/")}` : ` dal ${x.start_date.split("-").reverse().join("/")} al ${x.end_date.split("-").reverse().join("/")}`}).` : "");
      })
      .catch(() => alive && setAwayWarning(""));
    return () => { alive = false; };
  }, [open, form.assignee_id, form.start_date, form.due_date]);

  const finalPrice = computeFinalPrice(form.list_price, form.discount_type, form.discount_value);
  const discountError = form.discount_type === "percent" && Number(form.discount_value) > 100
    ? "Lo sconto non può superare il 100%"
    : form.discount_type === "amount" && Number(form.discount_value) > (Number(form.list_price) || 0)
    ? "Lo sconto non può superare il prezzo di listino" : "";

  const submit = async (e) => {
    e.preventDefault();
    const noPrice = !isIncluded && form.no_price;
    if (!isIncluded && !noPrice && discountError) return toast.error(discountError);
    setSaving(true);
    const body = {
      title: form.title, description: form.description || null, client_id: form.client_id ? Number(form.client_id) : null,
      category_service: form.category_service || null,
      status: form.status, priority: form.priority, assignee_id: form.assignee_id ? Number(form.assignee_id) : null,
      start_date: form.start_date || null, due_date: form.due_date || null,
      price_charged_to_client: isIncluded || noPrice ? 0 : finalPrice,
    };
    if (noPrice && !task) body.no_price = true;
    if (!isIncluded && !noPrice) {
      body.list_price = Number(form.list_price) || 0;
      body.discount_type = form.discount_type && Number(form.discount_value) > 0 ? form.discount_type : null;
      body.discount_value = body.discount_type ? Number(form.discount_value) : 0;
    }
    try {
      const { data: saved } = task ? await api.put(`/tasks/${task.id}`, body) : await api.post("/tasks", body);
      toast.success(task ? "Task aggiornato" : "Task creato");
      if (saved?.availability_warning) toast.warning(saved.availability_warning, { duration: 8000 });
      await onSaved?.();
      onOpenChange(false);
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    try {
      await api.delete(`/tasks/${task.id}`);
      toast.success("Task eliminato");
      onSaved();
      onOpenChange(false);
    } catch (err) {
      toast.error(errMsg(err));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="mx-4 max-h-[90vh] w-[calc(100%-2rem)] max-w-lg overflow-y-auto p-4 sm:p-6" data-testid="task-form-dialog">
        <DialogHeader><DialogTitle>{task ? "Modifica attività" : "Nuovo lavoro / attività"}</DialogTitle></DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <Field label="Titolo *"><Input required value={form.title} onChange={set("title")} data-testid="task-title-input" /></Field>
          <Field label="Descrizione"><Textarea value={form.description} onChange={set("description")} data-testid="task-description-input" /></Field>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Cliente">
              <NativeSelect value={form.client_id} onChange={set("client_id")} data-testid="task-client-select">
                <option value="">Seleziona cliente</option>
                {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </NativeSelect>
            </Field>
            <Field label="CATEGORIA SERVIZIO *">
              <NativeSelect required={!fromCalendar} disabled={Boolean(task?.subscription_included)} value={form.category_service} onChange={set("category_service")} data-testid="task-service-category-select">
                <option value="">Seleziona categoria</option>
                {SERVICE_CATEGORIES.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </NativeSelect>
            </Field>
            <Field label="Data inizio"><Input type="date" value={form.start_date} onChange={set("start_date")} /></Field>
            <Field label="Scadenza"><Input type="date" value={form.due_date} onChange={set("due_date")} data-testid="task-due-input" /></Field>
            {isIncluded ? (
              <Field label="Prezzo al cliente (€)" hint="Incluso nell'abbonamento"><Input type="number" disabled value={0} data-testid="task-price-input" /></Field>
            ) : (
              <div className="col-span-2 space-y-3 rounded-xl border border-slate-200 p-3" data-testid="task-pricing">
              <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
                <input type="checkbox" checked={Boolean(form.no_price)} onChange={set("no_price")} data-testid="task-no-price-checkbox" />
                Senza prezzo / incluso in un accordo
              </label>
              {form.no_price ? (
                <p className="text-xs text-slate-500" data-testid="task-no-price-hint">Nessun pagamento verrà creato per questo lavoro.</p>
              ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <Field label="Prezzo di listino (€)" hint={form.fromPriceList ? "Dal listino del cliente" : "Entrata da incassare, non il compenso"}>
                  <Input type="number" min={0} step="0.01" required value={form.list_price} onChange={setPrice("list_price")} data-testid="task-list-price-input" />
                </Field>
                <Field label="Sconto">
                  <div className="flex gap-1">
                    <NativeSelect value={form.discount_type} onChange={setPrice("discount_type")} className="w-20 px-2" data-testid="task-discount-type">
                      <option value="">—</option><option value="percent">%</option><option value="amount">€</option>
                    </NativeSelect>
                    <Input type="number" min={0} step="0.01" disabled={!form.discount_type} value={form.discount_value} onChange={setPrice("discount_value")} data-testid="task-discount-value" />
                  </div>
                </Field>
                <Field label="Prezzo finale">
                  <div className={`flex h-10 items-center rounded-lg border px-3 font-num font-bold ${discountError ? "border-rose-200 bg-rose-50 text-rose-700" : "border-slate-200 bg-slate-50 text-slate-900"}`} data-testid="task-final-price">
                    {eur(finalPrice)}
                  </div>
                </Field>
                {discountError && <p className="text-xs font-semibold text-rose-600 sm:col-span-3">{discountError}</p>}
                {!discountError && form.discount_type && Number(form.discount_value) > 0 && (
                  <p className="text-xs text-slate-500 sm:col-span-3">Il pagamento collegato userà il prezzo finale scontato.</p>
                )}
              </div>
              )}
              </div>
            )}
            {(form.category_service || fromCalendar) && (
              <p className={`col-span-2 rounded-lg px-3 py-2 text-sm font-medium ${isIncluded ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-800"}`} data-testid="task-billing-mode">
                {fromCalendar
                  ? "✓ Contenuto del piano editoriale: il credito è già scalato dal calendario."
                  : isIncluded
                  ? `✓ Incluso nell'abbonamento (verrà scalato 1 credito da ${SERVICE_CATEGORIES.find(([key]) => key === form.category_service)?.[1] ?? form.category_service}).`
                  : form.no_price
                  ? "Lavoro extra senza prezzo: non verrà creato nessun pagamento."
                  : "⚠ Nessun abbonamento attivo o crediti esauriti per questa categoria. Verrà fatturato come Lavoro Extra."}
              </p>
            )}
            <Field label="Stato">
              <NativeSelect value={form.status} onChange={set("status")} data-testid="task-status-select">
                {TASK_STATUSES.filter((s) => s.key !== "completato").map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
              </NativeSelect>
            </Field>
            <Field label="Priorità">
              <NativeSelect value={form.priority} onChange={set("priority")} data-testid="task-priority-select">
                {Object.entries(PRIORITY).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
              </NativeSelect>
            </Field>
          </div>
          {awayWarning && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-800" data-testid="task-away-warning">
              ⚠ {awayWarning} Puoi assegnarlo comunque.
            </p>
          )}
          {isAdmin ? (
            <Field label="Assegnatario">
              <NativeSelect value={form.assignee_id} onChange={set("assignee_id")} data-testid="task-assignee-select">
                <option value="">Non assegnato</option>
                {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </NativeSelect>
            </Field>
          ) : (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={String(form.assignee_id) === String(user.id)} onChange={setAssigneeToMe} data-testid="task-assign-me-checkbox" />Assegna a me
            </label>
          )}
          <DialogFooter className="gap-2 sm:justify-between">
            {canDelete ? (
              <ConfirmDialog testId="delete-task" title="Eliminare il task?" onConfirm={remove}
                trigger={<Button type="button" variant="ghost" className="text-rose-600" data-testid="delete-task-button"><Trash2 className="mr-2 h-4 w-4" />Elimina</Button>} />
            ) : <span />}
            <Button type="submit" disabled={saving} className="bg-indigo-600 hover:bg-indigo-700" data-testid="task-form-submit">
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}              {task ? "Salva" : "Crea attività"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
