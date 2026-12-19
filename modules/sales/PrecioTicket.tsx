"use client";

import { useEffect, useRef, useState } from "react";
import { formatMXN, leerPesos } from "@/lib/money";
import { Button } from "@/components/ui/button";

/** Types a higher price for one cart line. It lives on this ticket only: the
 *  product keeps its own. Lowering is the discount's job. */
export function PrecioTicket({
  nombre,
  minimo,
  actual,
  subido,
  onUsar,
  onCerrar,
}: {
  nombre: string;
  /** The normal price (cents): nothing below it is accepted. */
  minimo: number;
  actual: number;
  subido: boolean;
  /** Null goes back to the normal price. */
  onUsar: (cents: number | null) => void;
  onCerrar: () => void;
}) {
  const [texto, setTexto] = useState(String((subido ? actual : minimo) / 100));
  const cents = leerPesos(texto);
  const bajo = cents != null && cents < minimo;

  // On the cart's last line it opens behind the total: bring it whole into view.
  const caja = useRef<HTMLFormElement>(null);
  useEffect(() => {
    // Braces on purpose: newer Chrome returns a promise here, not a cleanup.
    caja.current?.scrollIntoView({ block: "nearest" });
  }, []);

  return (
    <form
      ref={caja}
      className="mt-2 space-y-2 rounded-xl bg-muted p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (cents != null && !bajo) onUsar(cents > minimo ? cents : null);
      }}
      onKeyDown={(e) => {
        // Esc closes this, it must not reach the till's "empty the sale".
        if (e.key !== "Escape") return;
        e.stopPropagation();
        onCerrar();
      }}
    >
      <label className="block text-xs font-semibold">
        Precio para este ticket
        <span className="mt-1.5 flex gap-2">
          <span className={`flex h-11 min-w-0 flex-1 items-center gap-1 rounded-lg border bg-background px-3 ${bajo ? "border-red-500" : "border-border"}`}>
            <span className="text-base font-normal text-muted-foreground">$</span>
            <input
              autoFocus
              inputMode="decimal"
              aria-label={`Precio de ${nombre} para este ticket`}
              aria-invalid={bajo}
              value={texto}
              onFocus={(e) => e.target.select()}
              onChange={(e) => setTexto(e.target.value.replace(/[^\d.,]/g, ""))}
              className="w-full min-w-0 bg-transparent text-base font-semibold tabular-nums outline-hidden"
            />
          </span>
          <Button type="submit" variant="primary" className="h-11 shrink-0 px-4" disabled={cents == null || bajo}>
            Usar
          </Button>
        </span>
      </label>
      <p role={bajo ? "alert" : undefined} className={`text-xs leading-relaxed ${bajo ? "text-red-700 dark:text-red-400" : "text-muted-foreground"}`}>
        {bajo
          ? `No puede ser menos de ${formatMXN(minimo)}. Para bajar usa el descuento.`
          : "Solo cambia en este ticket. El producto conserva su precio."}
      </p>
      {subido && (
        <Button type="button" variant="secondary" className="h-10 w-full" onClick={() => onUsar(null)}>
          Volver a {formatMXN(minimo)}
        </Button>
      )}
    </form>
  );
}
