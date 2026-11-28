import { Fragment, useMemo, useState } from "react";
import { BarChart3, Euro, Wallet } from "lucide-react";
import { toast } from "sonner";
import { Chip, EmptyState, NativeSelect, PageHeader, Panel, StatCard } from "@/components/common";
import { Switch } from "@/components/ui/switch";
import MonthPicker from "@/components/MonthPicker";
import { qs, useApi } from "@/lib/api";
import { currentPeriod, eur, fmtDate } from "@/lib/constants";
import { cn } from "@/lib/utils";

const TYPE_LABEL = { subscription: "Abbonamento", single_job: "Extra" };
const TYPE_CHIP = {
  subscription: "border-accent-200 bg-accent-50 text-accent-700",
  single_job: "border-amber-200 bg-amber-50 text-amber-800",
};
const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

export default function Reports() {
  const [mode, setMode] = useState("month");
  const [period, setPeriod] = useState(currentPeriod);
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [client, setClient] = useState("");
  const [operator, setOperator] = useState("");
  const [hideZero, setHideZero] = useState(false);
  const { data: clients } = useApi("/clients/basic");
  const { data: users } = useApi("/users/basic");
  const [pYear, pMonth] = period.split("-").map(Number);
  const params = mode === "all" ? { client_id: client, user_id: operator }
    : mode === "year" ? { client_id: client, user_id: operator, year }
    : { client_id: client, user_id: operator, year: pYear, month: pMonth };
  const { data, loading } = useApi(`/reports/jobs${qs(params)}`);
  const { data: lifetime } = useApi("/reports/lifetime");

  const rows = useMemo(() => (data?.rows || []).filter((r) => !hideZero || (r.client_revenue || 0) > 0), [data, hideZero]);
  // Una sola tabella, raggruppata per cliente con il subtotale.
  const groups = useMemo(() => {
    const map = new Map();
    rows.forEach((r) => {
      const name = r.client_name || "Senza cliente";
      if (!map.has(name)) map.set(name, []);
      map.get(name).push(r);
    });
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b, "it")).map(([name, items]) => ({
      name, items,
      revenue: items.reduce((s, r) => s + (r.client_revenue || 0), 0),
      payout: items.reduce((s, r) => s + (r.worker_payout || 0), 0),
    }));
  }, [rows]);
  const totals = data?.totals || { revenue: 0, expense: 0, margin: 0 };
  const counts = data?.counts || { subscription_jobs: 0, single_jobs: 0 };
  const hidden = (data?.rows?.length || 0) - rows.length;

  const exportCsv = () => {
    const header = "Data;Cliente;Lavoro;Tipo;Eseguito da;Entrata;Compenso;Margine";
    const num = (v) => (Number(v) || 0).toFixed(2).replace(".", ",");
    const lines = rows.map((r) => [fmtDate(r.date), r.client_name || "", r.task_title || r.description || "", TYPE_LABEL[r.billing_group] || "", r.user_name || "",
      num(r.client_revenue), num(r.worker_payout), num(r.margin)].map((v) => `"${String(v).replaceAll('"', '""')}"`).join(";"));
    const blob = new Blob([`﻿${[header, ...lines].join("\n")}`], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "resoconto-lavori.csv"; a.click();
    URL.revokeObjectURL(url);
  };
  const print = () => {
    const w = window.open("", "_blank");
    if (!w) { toast.error("Il browser ha bloccato la stampa"); return; }
    const body = groups.map((g) => g.items.map((r) => `<tr><td>${fmtDate(r.date)}</td><td>${esc(g.name)}</td><td>${esc(r.task_title || r.description)}</td><td>${TYPE_LABEL[r.billing_group] || ""}</td><td>${esc(r.user_name)}</td><td class="n">${eur(r.client_revenue)}</td><td class="n">${eur(r.worker_payout)}</td><td class="n">${eur(r.margin)}</td></tr>`).join("")
      + `<tr class="sub"><td colspan="5">Subtotale ${esc(g.name)}</td><td class="n">${eur(g.revenue)}</td><td class="n">${eur(g.payout)}</td><td class="n">${eur(g.revenue - g.payout)}</td></tr>`).join("");
    w.document.write(`<html><head><title>Resoconto lavori</title><style>body{font:12px Arial;margin:24px}table{width:100%;border-collapse:collapse}th,td{border-bottom:1px solid #ddd;padding:6px;text-align:left}.n{text-align:right;white-space:nowrap}.sub td{font-weight:bold;background:#f5f5f5}</style></head><body><h1>Resoconto lavori</h1><table><tr><th>Data</th><th>Cliente</th><th>Lavoro</th><th>Tipo</th><th>Eseguito da</th><th class="n">Entrata</th><th class="n">Compenso</th><th class="n">Margine</th></tr>${body}</table><p><b>Entrate:</b> ${eur(totals.revenue)} · <b>Compensi:</b> ${eur(totals.expense)} · <b>Margine:</b> ${eur(totals.margin)}</p></body></html>`);
    w.document.close();
    w.onload = () => w.print();
  };

  return <div data-testid="reports-page">
    <PageHeader eyebrow="Analytics" title="Resoconti" subtitle="Lavori eseguiti nel periodo, con entrate, compensi e margine per cliente."
      actions={<><button onClick={exportCsv} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold">Esporta CSV</button><button onClick={print} className="rounded-lg bg-accent-600 px-3 py-2 text-sm font-semibold text-accent-foreground">Stampa</button></>} />
    <div className="mb-6 flex flex-wrap items-center gap-3">
      <NativeSelect className="w-40" value={mode} onChange={(e) => setMode(e.target.value)} aria-label="Periodo" data-testid="reports-mode">
        <option value="month">Mese</option><option value="year">Anno intero</option><option value="all">Da sempre</option>
      </NativeSelect>
      {mode === "month" && <MonthPicker id="reports-period" value={period} onChange={setPeriod} testId="reports-period-filter" />}
      {mode === "year" && <input className="h-10 w-28 rounded-lg border border-slate-200 bg-white px-3" type="number" aria-label="Anno" value={year} onChange={(e) => setYear(e.target.value)} />}
      <NativeSelect className="w-48" value={client} onChange={(e) => setClient(e.target.value)} aria-label="Cliente"><option value="">Tutti i clienti</option>{(clients || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</NativeSelect>
      <NativeSelect className="w-48" value={operator} onChange={(e) => setOperator(e.target.value)} aria-label="Collaboratore"><option value="">Tutti i collaboratori</option>{(users || []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</NativeSelect>
      <label className="flex items-center gap-2 text-sm font-medium text-slate-600" title="Nasconde i lavori con entrata 0 € (per esempio quelli in abbonamento)">
        <Switch checked={hideZero} onCheckedChange={setHideZero} data-testid="reports-hide-zero" />Nascondi lavori a 0 €
      </label>
    </div>
    <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
      <StatCard label="Entrate dai lavori" value={eur(totals.revenue)} hint={`${counts.single_jobs} extra · ${counts.subscription_jobs} in abbonamento`} icon={Euro} tone="emerald" />
      <StatCard label="Compensi team" value={eur(totals.expense)} icon={Wallet} tone="rose" />
      <StatCard label="Margine" value={eur(totals.margin)} hint="Entrate − compensi" icon={BarChart3} tone="accent" />
    </div>
    <Panel title="Lavori effettuati" action={hidden > 0 ? <span className="text-xs text-slate-500">{hidden} lavori a 0 € nascosti</span> : null}>
      {loading && !data ? <p className="py-10 text-center text-slate-500">Caricamento report...</p> : !rows.length ? <EmptyState icon={BarChart3} title="Nessun lavoro nel periodo" /> : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="reports-table">
            <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-2 py-2.5">Data</th><th className="px-2 py-2.5">Cliente</th><th className="px-2 py-2.5">Lavoro</th><th className="px-2 py-2.5">Tipo</th>
                <th className="px-2 py-2.5">Eseguito da</th><th className="px-2 py-2.5 text-right">Entrata</th><th className="px-2 py-2.5 text-right">Compenso</th><th className="px-2 py-2.5 text-right">Margine</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <Fragment key={g.name}>
                  {g.items.map((r) => (
                    <tr key={r.id} className="border-t border-slate-100">
                      <td className="font-num whitespace-nowrap px-2 py-2 text-slate-600">{fmtDate(r.date)}</td>
                      <td className="px-2 py-2 text-slate-700">{g.name}</td>
                      <td className="px-2 py-2 font-medium text-slate-900">{r.task_title || r.description}</td>
                      <td className="px-2 py-2"><Chip className={TYPE_CHIP[r.billing_group]}>{TYPE_LABEL[r.billing_group]}</Chip></td>
                      <td className="px-2 py-2 text-slate-600">{r.user_name || ""}</td>
                      <td className="font-num whitespace-nowrap px-2 py-2 text-right">{eur(r.client_revenue)}</td>
                      <td className="font-num whitespace-nowrap px-2 py-2 text-right">{eur(r.worker_payout)}</td>
                      <td className={cn("font-num whitespace-nowrap px-2 py-2 text-right font-semibold", r.margin < 0 && "text-rose-600")}>{eur(r.margin)}</td>
                    </tr>
                  ))}
                  <tr className="border-t border-slate-200 bg-slate-50 text-sm font-bold text-slate-800" data-testid={`reports-subtotal-${g.name}`}>
                    <td className="px-2 py-2" colSpan={5}>Subtotale {g.name} <span className="font-normal text-slate-500">· {g.items.length} lavor{g.items.length === 1 ? "o" : "i"}</span></td>
                    <td className="font-num whitespace-nowrap px-2 py-2 text-right">{eur(g.revenue)}</td>
                    <td className="font-num whitespace-nowrap px-2 py-2 text-right">{eur(g.payout)}</td>
                    <td className={cn("font-num whitespace-nowrap px-2 py-2 text-right", g.revenue - g.payout < 0 && "text-rose-600")}>{eur(g.revenue - g.payout)}</td>
                  </tr>
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
    {lifetime && <section className="mt-6 rounded-2xl border border-slate-200/80 bg-white px-5 py-4 shadow-sm" data-testid="reports-lifetime">
      <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-500">Totali da sempre</p>
      <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-5">
        {[["Entrate lavori", lifetime.entrate_lavori], ["Canoni abbonamento", lifetime.canoni], ["Incassato", lifetime.incassato], ["Compensi team", lifetime.spese_totali], ["Utile sui lavori", lifetime.utile_netto]].map(([l, v]) => (
          <div key={l}><dt className="text-xs text-slate-500">{l}</dt><dd className="font-num text-base font-bold text-slate-900">{eur(v)}</dd></div>
        ))}
      </dl>
    </section>}
  </div>;
}
