"use client";

import { useEffect, useState } from "react";
import { Modal } from "@/components/ui/modal";
import { formatMXN } from "@/lib/money";
import { historialCredito, type MovimientoCredito } from "./actions";

const TIPO: Record<string, string> = {
  saldo_inicial: "Deuda de inicio",
  saldo_inicial_editado: "Deuda de inicio editada",
  nota: "Nota a crédito",
  nota_editada: "Nota editada",
  nota_cancelada: "Nota cancelada",
  venta_a_credito: "Venta pasada a crédito",
  abono: "Abono",
  limite: "Límite de crédito",
  plazo: "Días de crédito",
  bloqueo: "Crédito bloqueado",
  desbloqueo: "Crédito desbloqueado",
  liberado_hoy: "Liberado por hoy",
  autorizacion_solicitada: "Pidió autorización",
  autorizacion_aceptada: "Autorizó",
  autorizacion_rechazada: "Rechazó",
  autorizacion_usada: "Nota autorizada guardada",
  autorizacion_cancelada: "Canceló la solicitud",
};

function valor(tipo: string, v: number | null): string {
  if (v == null) return "—";
  return tipo === "plazo" ? `${v} días` : formatMXN(v);
}

/** Every debt movement of one customer, and who made it. Dueños and encargados. */
export function HistorialCreditoModal({ customerId, nombre, onClose }: { customerId: string; nombre: string; onClose: () => void }) {
  const [filas, setFilas] = useState<MovimientoCredito[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    historialCredito(customerId).then((r) => (r.ok ? setFilas(r.data) : setError(r.error)));
  }, [customerId]);

  return (
    <Modal open onClose={onClose} title={`Historial de crédito · ${nombre}`} className="max-w-lg">
      {error ? (
        <p className="text-sm text-red-700">{error}</p>
      ) : !filas ? (
        <p className="text-sm text-muted-foreground">Cargando…</p>
      ) : filas.length === 0 ? (
        <p className="text-sm text-muted-foreground">Sin movimientos todavía.</p>
      ) : (
        <ol className="max-h-[60vh] space-y-2 overflow-y-auto">
          {filas.map((m, i) => {
            const conMontos = m.monto_antes != null || m.monto_despues != null;
            return (
              <li key={i} className="rounded-lg border border-border p-2 text-sm">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-medium">{TIPO[m.tipo] ?? m.tipo}</span>
                  <time className="shrink-0 text-xs text-muted-foreground">
                    {new Date(m.created_at).toLocaleString("es-MX", { dateStyle: "short", timeStyle: "short" })}
                  </time>
                </div>
                {conMontos && (
                  <p className="tabular-nums">
                    {m.tipo === "autorizacion_usada"
                      ? valor(m.tipo, m.monto_despues)
                      : `${valor(m.tipo, m.monto_antes)} → ${valor(m.tipo, m.monto_despues)}`}
                  </p>
                )}
                {m.detalle && <p className="text-xs text-muted-foreground">{m.detalle}</p>}
                <p className="text-xs text-muted-foreground">Por {m.quien}</p>
              </li>
            );
          })}
        </ol>
      )}
    </Modal>
  );
}
