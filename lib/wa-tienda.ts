import { MARCA } from "@/lib/marca";

// The shop's public WhatsApp: the storefront chrome and the Ruli landing both
// link to it. STORE_WHATSAPP is digits with country code (52…).

export function waHref(whatsapp: string | null) {
  const text = encodeURIComponent(`Hola ${MARCA.tienda.nombre}, me interesa una refacción`);
  return whatsapp ? `https://wa.me/${whatsapp}?text=${text}` : `https://wa.me/?text=${text}`;
}

export function prettyPhone(w: string | null): string | null {
  if (!w) return null;
  const d = w.replace(/\D/g, "");
  const local = d.startsWith("52") ? d.slice(2) : d;
  if (local.length !== 10) return `+${d}`;
  // Only CDMX, Guadalajara and Monterrey have a 2-digit area code.
  const lada = /^(55|56|33|81)/.test(local) ? 2 : 3;
  return `+52 ${local.slice(0, lada)} ${local.slice(lada, 6)} ${local.slice(6)}`;
}
