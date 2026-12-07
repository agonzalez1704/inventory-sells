"use client";

import { MapPin, Store } from "lucide-react";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import type { EntregaVenta } from "./actions";

/**
 * How the sale or credit note leaves the shop (Ruli). A domicilio takes the
 * address from the ficha, editable. The picker never decides who picks: the
 * database does (every note, and every delivery, goes to the surtidores).
 */
export function EntregaPicker({
  value,
  onChange,
  direccionFicha,
  recibeSugerido,
  cobrable = false,
}: {
  value: EntregaVenta;
  onChange: (e: EntregaVenta) => void;
  direccionFicha: string | null;
  recibeSugerido: string | null;
  /** A credit note: it may instead be paid to the repartidor on delivery. */
  cobrable?: boolean;
}) {
  const domicilio = value.entrega === "domicilio";
  const opcion = (activa: boolean) =>
    cn(
      "flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-left transition-colors",
      activa ? "border-foreground bg-background shadow-xs" : "border-border text-muted-foreground hover:text-foreground",
    );

  return (
    <div className="space-y-2">
      <p className="text-xs font-medium text-muted-foreground">¿Cómo se entrega?</p>
      <div className="flex gap-2">
        <button type="button" className={opcion(!domicilio)} onClick={() => onChange({ entrega: "presencial" })}>
          <Store className="h-4 w-4 shrink-0" />
          <span className="min-w-0">
            <span className="block text-sm font-semibold text-foreground">Presencial</span>
            <span className="block truncate text-xs">Se lo lleva en mostrador</span>
          </span>
        </button>
        <button
          type="button"
          className={opcion(domicilio)}
          onClick={() =>
            !domicilio &&
            onChange({ entrega: "domicilio", direccion: direccionFicha ?? "", recibe: recibeSugerido ?? "", ruta: "ruta" })
          }
        >
          <MapPin className="h-4 w-4 shrink-0" />
          <span className="min-w-0">
            <span className="block text-sm font-semibold text-foreground">Envío a domicilio</span>
            <span className="block truncate text-xs">A su dirección</span>
          </span>
        </button>
      </div>
      {domicilio && (
        <div className="space-y-2 rounded-xl border border-border bg-muted/40 p-3">
          <textarea
            value={value.direccion ?? ""}
            onChange={(e) => onChange({ ...value, direccion: e.target.value })}
            placeholder="Calle, número, colonia, municipio"
            rows={2}
            className={cn(
              "w-full resize-none rounded-lg border bg-background px-3 py-2 text-base sm:text-sm",
              (value.direccion ?? "").trim() ? "border-border" : "border-red-400",
            )}
          />
          <Input
            value={value.recibe ?? ""}
            onChange={(e) => onChange({ ...value, recibe: e.target.value })}
            placeholder="Recibe (nombre y teléfono)"
            className="h-10 bg-background text-base sm:text-sm"
          />
          <div className="flex gap-2">
            {(
              [
                ["ruta", "Ruta del día"],
                ["expres", "Exprés"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => onChange({ ...value, ruta: k })}
                className={cn(
                  "h-8 flex-1 cursor-pointer rounded-lg border text-sm font-medium",
                  (value.ruta ?? "ruta") === k ? "border-foreground bg-background" : "border-border text-muted-foreground",
                )}
              >
                {label}
              </button>
            ))}
          </div>
          {cobrable && (
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={!!value.cobra}
                onChange={(e) => onChange({ ...value, cobra: e.target.checked })}
                className="h-4 w-4 accent-foreground"
              />
              <span>
                <span className="font-medium">Cobra el repartidor al entregar</span>
                <span className="block text-xs text-muted-foreground">Marca la forma de pago al entregar</span>
              </span>
            </label>
          )}
        </div>
      )}
    </div>
  );
}
