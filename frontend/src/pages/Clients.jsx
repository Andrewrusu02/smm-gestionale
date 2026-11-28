import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AlertTriangle, ArrowDown, ArrowUp, ArrowUpDown, LayoutGrid, Loader2, Plus, RefreshCw, Rows3, Search, Users } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Chip, EmptyState, Loading, PageHeader } from "@/components/common";
import PackageUsage from "@/components/PackageUsage";
import ClientFormDialog from "@/pages/ClientFormDialog";
import { api, errMsg, useApi } from "@/lib/api";
import { eur, fmtDate, PACKAGE_STYLE } from "@/lib/constants";
import { cn } from "@/lib/utils";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { useUrlParam } from "@/lib/useUrlParam";

const TABS = [["tutti", "Tutti"], ["abbonamento", "Con abbonamento"]];
const VIEW_KEY = "smm.clients.view";

function RenewButton({ c, onRenewed }) {
  const [busy, setBusy] = useState(false);
  const renew = async (e) => {
    e.stopPropagation();
    setBusy(true);
    try {
      await api.post(`/clients/${c.id}/renew`);
      toast.success(`Pacchetto di ${c.name} rinnovato`);
      await onRenewed();
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button size="sm" onClick={renew} disabled={busy} className="h-7 bg-rose-600 px-2.5 text-xs hover:bg-rose-700" data-testid={`renew-client-${c.id}`}>
      {busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1 h-3.5 w-3.5" />}Rinnova
    </Button>
  );
}

function ClientCard({ c, onOpen, onRenewed }) {
  const style = c.package ? PACKAGE_STYLE[c.package] : null;
  const contact = c.contact_name || c.email;
  return (
    <div role="button" tabIndex={0} onClick={onOpen} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && onOpen()} data-testid={`client-card-${c.id}`}
      className={cn("group cursor-pointer rounded-2xl border border-slate-200/80 bg-white p-5 text-left shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md rise", !c.active && "opacity-60")}>
      <div className="mb-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-base font-bold text-slate-900">{c.name}</p>
          {contact && <p className="truncate text-xs text-slate-500">{contact}</p>}
        </div>
        {style && <Chip className={style.chip}>{`${style.label} · ${eur(c.package_info?.price)}`}</Chip>}
      </div>
      {c.credits_exhausted && (
        <div className="mb-3 flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2" data-testid={`client-${c.id}-exhausted`}>
          <span className="text-xs font-semibold text-rose-700">Crediti esauriti</span>
          <RenewButton c={c} onRenewed={onRenewed} />
        </div>
      )}
      {c.package ? (
        <PackageUsage usage={c.usage} pkg={c.package} compact testPrefix={`client-${c.id}-usage`} />
      ) : (
        <p className={cn("font-num text-lg font-bold", c.balance ? "text-amber-700" : "text-slate-400")}>
          {c.balance ? `Da incassare ${eur(c.balance)}` : "Nessun importo da incassare"}
        </p>
      )}
      <div className="mt-4 flex items-center gap-3 border-t border-slate-100 pt-3 text-xs text-slate-500">
        <span>{c.open_tasks} task aperti</span>
        {c.overdue_count > 0 && <span className="flex items-center gap-1 font-semibold text-rose-600"><AlertTriangle className="h-3 w-3" />{c.overdue_count} in ritardo</span>}
        {!c.active && <span className="ml-auto font-semibold">Disattivato</span>}
      </div>
    </div>
  );
}

const COLUMNS = [
  { key: "name", label: "Cliente", value: (c) => c.name.toLowerCase() },
  { key: "package", label: "Pacchetto", value: (c) => (c.package ? PACKAGE_STYLE[c.package]?.label || c.package : "") },
  { key: "credits", label: "Crediti rimasti", value: (c) => c.credits_remaining ?? -1, num: true },
  { key: "balance", label: "Da incassare", value: (c) => c.balance || 0, num: true },
  { key: "overdue", label: "In ritardo", value: (c) => c.overdue_amount || 0, num: true },
  { key: "tasks", label: "Task aperti", value: (c) => c.open_tasks || 0, num: true },
  { key: "last", label: "Ultimo lavoro", value: (c) => c.last_work_date || "", num: true },
];

function ClientTable({ items, onOpen }) {
  const [sort, setSort] = useState({ key: "name", dir: 1 });
  const rows = useMemo(() => {
    const col = COLUMNS.find((x) => x.key === sort.key);
    return [...items].sort((a, b) => {
      const va = col.value(a), vb = col.value(b);
      return (va < vb ? -1 : va > vb ? 1 : 0) * sort.dir;
    });
  }, [items, sort]);
  const toggle = (key) => setSort((s) => (s.key === key ? { key, dir: -s.dir } : { key, dir: COLUMNS.find((x) => x.key === key).num ? -1 : 1 }));
  return (
    <div className="overflow-x-auto rounded-2xl border border-slate-200/80 bg-white shadow-sm" data-testid="clients-table">
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wider text-slate-500">
          <tr>
            {COLUMNS.map((col) => {
              const Icon = sort.key !== col.key ? ArrowUpDown : sort.dir > 0 ? ArrowUp : ArrowDown;
              return (
                <th key={col.key} className={cn("whitespace-nowrap px-3 py-2.5", col.num && "text-right")} aria-sort={sort.key === col.key ? (sort.dir > 0 ? "ascending" : "descending") : "none"}>
                  <button type="button" onClick={() => toggle(col.key)} className={cn("inline-flex items-center gap-1 uppercase hover:text-slate-800", sort.key === col.key && "text-slate-800")} data-testid={`clients-sort-${col.key}`}>
                    {col.label}<Icon className="h-3 w-3" />
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => {
            const style = c.package ? PACKAGE_STYLE[c.package] : null;
            return (
              <tr key={c.id} onClick={() => onOpen(c)} className={cn("cursor-pointer border-t border-slate-100 hover:bg-slate-50", !c.active && "opacity-60")} data-testid={`client-row-${c.id}`}>
                <td className="px-3 py-2.5 font-semibold text-slate-900">{c.name}</td>
                <td className="px-3 py-2.5">{style ? <Chip className={style.chip}>{style.label}</Chip> : <span className="text-slate-400">Nessuno</span>}</td>
                <td className={cn("font-num px-3 py-2.5 text-right", c.credits_exhausted && "font-semibold text-rose-600")}>{c.credits_remaining ?? ""}</td>
                <td className="font-num whitespace-nowrap px-3 py-2.5 text-right">{c.balance ? eur(c.balance) : ""}</td>
                <td className="font-num whitespace-nowrap px-3 py-2.5 text-right font-semibold text-rose-600">{c.overdue_amount ? eur(c.overdue_amount) : ""}</td>
                <td className="font-num px-3 py-2.5 text-right">{c.open_tasks || ""}</td>
                <td className="font-num whitespace-nowrap px-3 py-2.5 text-right text-slate-600">{c.last_work_date ? fmtDate(c.last_work_date) : ""}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default function Clients() {
  const { data, loading, reload } = useApi("/clients");
  const [tab, setTab] = useState("tutti");
  const [q, setQ] = useState("");
  const [view, setViewState] = useState(() => { try { return localStorage.getItem(VIEW_KEY) || "card"; } catch { return "card"; } });
  const setView = (v) => { setViewState(v); try { localStorage.setItem(VIEW_KEY, v); } catch {} };
  useUrlParam("q", setQ);
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();

  const filtered = useMemo(() => (data || []).filter((c) =>
    (tab === "tutti" || (tab === "abbonamento" && c.package)) && c.name.toLowerCase().includes(q.toLowerCase())), [data, tab, q]);
  // Regola unica calcolata dal backend (services.is_active_client), uguale a quella della dashboard.
  const isActive = (c) => Boolean(c.is_active);
  const activeClients = filtered.filter(isActive);
  const inactiveClients = filtered.filter((c) => !isActive(c));
  const openClient = (c) => navigate(`/clienti/${c.id}`);
  const render = (items) => (view === "table" ? <ClientTable items={items} onOpen={openClient} /> : (
    <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
      {items.map((c) => <ClientCard key={c.id} c={c} onOpen={() => openClient(c)} onRenewed={reload} />)}
    </div>
  ));

  return (
    <div data-testid="clients-page">
      <PageHeader eyebrow="Anagrafica" title="Clienti" subtitle="Anagrafiche con abbonamenti, crediti e importi da incassare."
        actions={<Button onClick={() => setOpen(true)} className="rounded-xl bg-indigo-600 hover:bg-indigo-700" data-testid="add-client-button"><Plus className="mr-2 h-4 w-4" />Nuovo cliente</Button>} />
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex rounded-xl bg-slate-200/60 p-1">
            {TABS.map(([k, l]) => (
              <button key={k} onClick={() => setTab(k)} data-testid={`clients-tab-${k}`}
                className={cn("rounded-lg px-4 py-1.5 text-sm font-semibold transition-colors", tab === k ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-700")}>{l}</button>
            ))}
          </div>
          <div className="inline-flex rounded-xl bg-slate-200/60 p-1" role="group" aria-label="Vista">
            {[["card", "Card", LayoutGrid], ["table", "Tabella", Rows3]].map(([k, l, Icon]) => (
              <button key={k} onClick={() => setView(k)} aria-pressed={view === k} data-testid={`clients-view-${k}`}
                className={cn("inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors", view === k ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-700")}>
                <Icon className="h-4 w-4" />{l}
              </button>
            ))}
          </div>
        </div>
        <div className="relative w-full sm:w-72">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input placeholder="Cerca cliente..." value={q} onChange={(e) => setQ(e.target.value)} className="bg-white pl-9" data-testid="clients-search-input" />
        </div>
      </div>
      {loading ? <Loading /> : activeClients.length === 0 && inactiveClients.length === 0 ? (
        <EmptyState icon={Users} title="Nessun cliente" text="Aggiungi il primo cliente per iniziare a pianificare contenuti e incassi." testId="clients-empty"
          action={<Button onClick={() => setOpen(true)} variant="outline">Aggiungi cliente</Button>} />
      ) : activeClients.length ? render(activeClients) : null}
      {!loading && inactiveClients.length > 0 && (
        <Accordion type="single" collapsible className="mt-8 rounded-2xl border border-slate-200 bg-white px-5 shadow-sm" data-testid="inactive-clients-accordion">
          <AccordionItem value="inactive" className="border-0">
            <AccordionTrigger className="py-4 no-underline hover:no-underline">
              <span><span className="font-bold text-slate-800">Clienti non attivi attualmente</span><span className="ml-2 text-sm font-normal text-slate-500">({inactiveClients.length})</span></span>
            </AccordionTrigger>
            <AccordionContent className="pt-2">
              {render(inactiveClients)}
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      )}
      <ClientFormDialog open={open} onOpenChange={setOpen} onSaved={reload} />
    </div>
  );
}
