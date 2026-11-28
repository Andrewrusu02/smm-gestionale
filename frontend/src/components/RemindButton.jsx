import { BellRing, Copy, Mail, MessageCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { reminderLinks } from "@/lib/reminders";

/** "Sollecita": apre WhatsApp o una mail con il testo già scritto; senza contatti copia il testo. */
export default function RemindButton({ payment, className }) {
  const { whatsapp, email, text } = reminderLinks(payment);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); toast.success("Testo del sollecito copiato"); } catch { toast.error("Copia non riuscita"); }
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline" className={`h-7 border-rose-200 px-2 text-xs text-rose-700 hover:bg-rose-50 ${className || ""}`} data-testid={`remind-${payment.id}`}>
          <BellRing className="mr-1 h-3.5 w-3.5" />Sollecita
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {whatsapp && <DropdownMenuItem asChild><a href={whatsapp} target="_blank" rel="noreferrer"><MessageCircle className="mr-2 h-4 w-4" />WhatsApp</a></DropdownMenuItem>}
        {email && <DropdownMenuItem asChild><a href={email}><Mail className="mr-2 h-4 w-4" />Email</a></DropdownMenuItem>}
        <DropdownMenuItem onSelect={copy}><Copy className="mr-2 h-4 w-4" />Copia testo</DropdownMenuItem>
        {!whatsapp && !email && <p className="px-2 pb-1.5 text-xs text-slate-500">Aggiungi telefono o email nella scheda cliente.</p>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
