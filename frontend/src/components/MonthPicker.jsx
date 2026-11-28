import { ChevronLeft, ChevronRight } from "lucide-react";
import { Input } from "@/components/ui/input";
import { shiftPeriod } from "@/lib/constants";

/**
 * Selettore del mese uguale in tutte le pagine: etichetta "Mese", frecce mese precedente/successivo e
 * campo mese nativo. value/onChange usano il formato "aaaa-mm"; con allowEmpty il campo può essere svuotato
 * (= tutti i mesi).
 */
export default function MonthPicker({ id, value, onChange, testId, allowEmpty = false, label = "Mese" }) {
  const step = (delta) => value && onChange(shiftPeriod(value, delta));
  return (
    <div className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white p-1.5 shadow-sm">
      <label htmlFor={id} className="pl-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500">{label}</label>
      <button type="button" onClick={() => step(-1)} disabled={!value} aria-label="Mese precedente"
        className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40">
        <ChevronLeft className="h-4 w-4" />
      </button>
      <Input id={id} type="month" value={value || ""} data-testid={testId} className="h-8 w-40 bg-white"
        onChange={(e) => (e.target.value || allowEmpty) && onChange(e.target.value)} />
      <button type="button" onClick={() => step(1)} disabled={!value} aria-label="Mese successivo"
        className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40">
        <ChevronRight className="h-4 w-4" />
      </button>
    </div>
  );
}
