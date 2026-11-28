import { eur, fmtDate } from "@/lib/constants";

/** Testo del sollecito per un pagamento in ritardo: cliente, descrizione, importo e scadenza. */
export function reminderText(p) {
  const what = p.description || p.task_title || "il pagamento";
  return `Gentile ${p.client_name || "cliente"}, ti ricordiamo il pagamento di "${what}" di ${eur(p.amount)}, `
    + `scaduto il ${fmtDate(p.due_date)}. Se hai già provveduto, ignora pure questo messaggio. Grazie!`;
}

/** Numero per wa.me: solo cifre, prefisso internazionale (39 se manca per i numeri italiani). */
export function whatsappNumber(phone) {
  let digits = String(phone || "").replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.length === 10 && /^[03]/.test(digits)) digits = `39${digits}`;
  return digits.length >= 8 ? digits : "";
}

export function reminderLinks(p) {
  const text = reminderText(p);
  const number = whatsappNumber(p.client_phone);
  return {
    whatsapp: number ? `https://wa.me/${number}?text=${encodeURIComponent(text)}` : null,
    email: p.client_email
      ? `mailto:${p.client_email}?subject=${encodeURIComponent(`Promemoria pagamento - ${p.description || "scadenza"}`)}&body=${encodeURIComponent(text)}`
      : null,
    text,
  };
}
