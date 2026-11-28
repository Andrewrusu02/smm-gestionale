import { useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, KanbanSquare, Scale, TrendingDown, TrendingUp, Trophy, Wallet } from "lucide-react";
import {
  Bar, BarChart, CartesianGrid, Cell, Legend, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { Chip, Loading, PageHeader, Panel, StatCard } from "@/components/common";
import { useApi } from "@/lib/api";
import { currentPeriod, eur, eurShort, fmtDate, periodLabel } from "@/lib/constants";
import { useAuth } from "@/context/AuthContext";
import { chartAccent, useAccent } from "@/lib/accent";
import ForecastPanel from "@/components/ForecastPanel";
import MonthPicker from "@/components/MonthPicker";
import RemindButton from "@/components/RemindButton";

const tooltipStyle = { borderRadius: 12, border: "1px solid #e2e8f0", fontSize: 12 };

function RevenueChart({ series }) {
  const data = series.map((s) => ({ ...s, label: periodLabel(s.period) }));
  return (
    <ResponsiveContainer width="100%" height={300}>
      <BarChart data={data} barGap={4}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
        <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={12} />
        <YAxis tickLine={false} axisLine={false} fontSize={12} tickFormatter={(v) => eurShort(v)} width={64} />
        <Tooltip formatter={(v) => eur(v)} contentStyle={tooltipStyle} cursor={{ fill: "#f1f5f9" }} />
        <Legend iconType="circle" wrapperStyle={{ fontSize: 12 }} />
        <Bar dataKey="abbonamenti" name="Abbonamenti" stackId="e" fill="#10B981" />
        <Bar dataKey="lavori_singoli" name="Lavori singoli" stackId="e" fill="#6EE7B7" radius={[6, 6, 0, 0]} />
        <Bar dataKey="costi" name="Costi (compensi + spese)" fill="#EF4444" radius={[6, 6, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}

function ProfitChart({ series }) {
  const accent = chartAccent(useAccent());
  const data = series.map((s) => ({ ...s, label: periodLabel(s.period) }));
  return (
    <ResponsiveContainer width="100%" height={240}>
      <BarChart data={data}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
        <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={12} />
        <YAxis tickLine={false} axisLine={false} fontSize={12} tickFormatter={(v) => eurShort(v)} width={64} />
        <Tooltip formatter={(v) => eur(v)} contentStyle={tooltipStyle} cursor={{ fill: "#f1f5f9" }} />
        <ReferenceLine y={0} stroke="#94a3b8" />
        <Bar dataKey="utile_reale" name="Utile reale" radius={[6, 6, 0, 0]}>
          {data.map((d) => <Cell key={d.period} fill={d.utile_reale < 0 ? "#F43F5E" : accent} />)}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

function Profitability({ rows }) {
  if (!rows?.length) return <p className="py-10 text-center text-sm text-slate-500">Nessun canone o lavoro nel mese.</p>;
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.margine)));
  return (
    <ul className="max-h-[300px] space-y-3 overflow-y-auto pr-1" data-testid="client-profitability">
      {rows.map((r) => (
        <li key={r.client_id} title={`Canone ${eur(r.canone)} · extra ${eur(r.extra)} · compensi ${eur(r.compensi)}`}>
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <Link to={`/clienti/${r.client_id}`} className="truncate font-semibold text-slate-800 hover:text-accent-700">{r.client_name}</Link>
            <span className={`font-num shrink-0 font-bold ${r.margine < 0 ? "text-rose-600" : "text-slate-900"}`}>{eur(r.margine)}</span>
          </div>
          <div className="mt-1 h-1.5 rounded-full bg-slate-100">
            <div className={`h-full rounded-full ${r.margine < 0 ? "bg-rose-500" : "bg-emerald-500"}`} style={{ width: `${(Math.abs(r.margine) / max) * 100}%` }} />
          </div>
          <p className="mt-0.5 text-xs text-slate-500">{eur(r.fatturato)} fatturato − {eur(r.compensi)} compensi</p>
        </li>
      ))}
    </ul>
  );
}

function Leaderboard({ rows }) {
  const max = Math.max(1, ...rows.map((r) => r.completed_month));
  if (!rows.length) return <p className="text-sm text-slate-500">Nessun membro del team.</p>;
  return (
    <ol className="space-y-3">
      {rows.map((r, i) => (
        <li key={r.user_id} className="flex items-center gap-3" data-testid={`leaderboard-row-${r.user_id}`}>
          <span className={`font-num flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-xs font-bold ${i === 0 ? "bg-amber-100 text-amber-700" : "bg-slate-100 text-slate-500"}`}>{i + 1}</span>
          <div className="min-w-0 flex-1">
            <div className="flex justify-between text-sm">
              <span className="truncate font-semibold text-slate-800">{r.name}</span>
              <span className="font-num text-slate-500">{r.completed_month} task</span>
            </div>
            <div className="mt-1 h-1.5 rounded-full bg-slate-100">
              <div className="h-full rounded-full bg-accent-500 transition-all duration-700" style={{ width: `${(r.completed_month / max) * 100}%` }} />
            </div>
          </div>
        </li>
      ))}
    </ol>
  );
}

function PaymentList({ items, empty, testId, remind }) {
  if (!items.length) return <p className="text-sm text-slate-500">{empty}</p>;
  return (
    <ul className="divide-y divide-slate-100" data-testid={testId}>
      {items.map((p) => (
        <li key={p.id} className="flex items-center justify-between py-2.5 text-sm">
          <div className="min-w-0">
            <p className="truncate font-semibold text-slate-800">{p.client_name}</p>
            <p className="truncate text-xs text-slate-500">{p.description ? `${p.description} · ` : ""}scadenza {fmtDate(p.due_date)}</p>
          </div>
          <span className="flex shrink-0 items-center gap-2">
            <span className="font-num font-bold">{eur(p.amount)}</span>
            {remind && <RemindButton payment={p} />}
          </span>
        </li>
      ))}
    </ul>
  );
}

export default function Dashboard() {
  const { user } = useAuth();
  const [period, setPeriod] = useState(currentPeriod);
  const [selectedYear, selectedMonth] = period.split("-");
  const { data, loading } = useApi(`/dashboard?months=6&year=${selectedYear}&month=${selectedMonth}`);
  if (!data) return <Loading />;
  const k = data.kpi;
  return (
    <div data-testid="admin-dashboard">
      <PageHeader
        eyebrow="Reportistica"
        title={`Ciao ${user.name}`}
        subtitle="Fatturato, costi e utile del mese scelto, con i pagamenti da sollecitare."
        actions={<MonthPicker id="dashboard-period" value={period} onChange={setPeriod} testId="dashboard-period-filter" />}
      />
      <div className="relative mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label={`Fatturato · ${periodLabel(period, true)}`} value={eur(k.fatturato_mese)} hint={`Incassato: ${eur(k.incassato_mese)}`} icon={TrendingUp} tone="emerald" testId="kpi-entrate" />
        <StatCard label="Costi" value={eur(k.costi_mese)} hint={`Compensi ${eur(k.spese_mese)} + spese ${eur(k.spese_generali_mese)}`} icon={TrendingDown} tone="rose" testId="kpi-costi" className="rise-1" />
        <Link to="/spese" className="block" data-testid="kpi-utile-reale-link">
          <StatCard label="Utile reale" value={eur(k.utile_reale_mese)} hint="Fatturato − costi" icon={Scale} tone={k.utile_reale_mese < 0 ? "rose" : "accent"} testId="kpi-utile-reale" className="h-full rise-2" />
        </Link>
        <Link to="/pagamenti" className="block" data-testid="kpi-da-incassare-link">
          <StatCard label="Da incassare" value={eur(k.da_incassare)} hint={k.da_incassare_ritardo ? `di cui ${eur(k.da_incassare_ritardo)} in ritardo` : "Nessun ritardo"} icon={k.da_incassare_ritardo ? AlertTriangle : Wallet} tone={k.da_incassare_ritardo ? "rose" : "slate"} testId="kpi-da-incassare" className="h-full rise-3" />
        </Link>
        {loading && <div className="absolute inset-0 flex items-center justify-center rounded-2xl bg-white/60"><span className="h-5 w-5 animate-spin rounded-full border-2 border-accent-500 border-t-transparent" aria-label="Aggiornamento" /></div>}
      </div>
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <Panel title="Entrate vs costi" className="xl:col-span-2" testId="chart-revenue"><RevenueChart series={data.series} /></Panel>
        <Panel title="Redditività per cliente" action={<span className="text-xs text-slate-500">{periodLabel(period, true)}</span>} testId="chart-profitability"><Profitability rows={data.client_profitability} /></Panel>
        <Panel title="Utile reale mensile" className="xl:col-span-2" testId="chart-profit"><ProfitChart series={data.series} /></Panel>
        <Panel title="Pagamenti in ritardo" action={<Link to="/pagamenti" className="text-xs font-semibold text-accent-600 hover:underline" data-testid="dashboard-link-pagamenti">Gestisci</Link>}>
          <PaymentList items={data.overdue_payments} empty="Nessun pagamento in ritardo." testId="overdue-list" remind />
        </Panel>
        <ForecastPanel />
        <Panel title="Classifica produttività" action={<Trophy className="h-4 w-4 text-amber-500" />} testId="leaderboard"><Leaderboard rows={data.leaderboard} /></Panel>
        <Panel title="Scadenze nei prossimi 10 giorni">
          <PaymentList items={data.upcoming_payments} empty="Nessuna scadenza imminente." testId="upcoming-list" />
        </Panel>
        <Panel title="Operatività" action={<KanbanSquare className="h-4 w-4 text-slate-400" />}>
          <div className="space-y-3 text-sm">
            <div className="flex justify-between"><span className="text-slate-500">Task aperti</span><span className="font-num font-bold" data-testid="ops-open-tasks">{k.task_aperti}</span></div>
            <div className="flex justify-between"><span className="text-slate-500">Da prendere in carico</span><Chip className="bg-amber-50 text-amber-700 border-amber-200">{k.task_non_assegnati}</Chip></div>
            <div className="flex justify-between"><span className="text-slate-500">Clienti attivi</span><span className="font-num font-bold" data-testid="ops-active-clients">{k.clienti_attivi}</span></div>
            <div className="flex justify-between"><span className="text-slate-500">Abbonamenti attivi</span><span className="font-num font-bold">{k.abbonamenti_attivi}</span></div>
            <div className="flex justify-between"><span className="text-slate-500">Valore abbonamenti al mese</span><span className="font-num font-bold" data-testid="kpi-mrr">{eur(k.mrr)}</span></div>
          </div>
        </Panel>
      </div>
    </div>
  );
}
