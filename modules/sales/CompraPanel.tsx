"use client";

import { useEffect, useState, useTransition } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { formatMXN } from "@/lib/money";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { guardarProveedor, mandarPedidosDeVenta, proveedoresParaCompra, type ProveedorPos } from "./compra";
import type { PedidoProveedor } from "@/modules/compras/pedido";

export type GrupoCompra = { inventoryId: string; almacen: string; piezas: { nombre: string; qty: number }[] };

const tel = (t: string | null) => (t ? t.replace(/(\d{3})(\d{3})(\d{4})/, "$1 $2 $3") : "Sin WhatsApp");
const lista = (ps: { nombre: string; qty: number }[]) => ps.map((p) => `${p.qty} × ${p.nombre}`).join(", ");

/** The extra step: who each almacén's pieces are bought from. */
export function CompraPanel({
  open,
  grupos,
  elegidos,
  onElegir,
  total,
  credito,
  onSeguir,
  onClose,
}: {
  open: boolean;
  grupos: GrupoCompra[];
  /** inventory_id -> proveedor_id */
  elegidos: Record<string, string>;
  onElegir: (inventoryId: string, proveedorId: string) => void;
  total: number;
  credito: boolean;
  onSeguir: () => void;
  onClose: () => void;
}) {
  const [provs, setProvs] = useState<ProveedorPos[] | null>(null);
  const [ultimos, setUltimos] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open) return;
    let vivo = true;
    proveedoresParaCompra()
      .then((r) => {
        if (!vivo) return;
        setProvs(r.proveedores);
        setUltimos(r.ultimos);
      })
      .catch(() => vivo && toast.error("No se pudieron leer los proveedores. Cierra y vuelve a intentar."));
    return () => {
      vivo = false;
    };
  }, [open]);

  // The last one used for that almacén comes already chosen.
  useEffect(() => {
    if (!open) return;
    for (const g of grupos) if (!elegidos[g.inventoryId] && ultimos[g.inventoryId]) onElegir(g.inventoryId, ultimos[g.inventoryId]);
  }, [open, grupos, elegidos, ultimos, onElegir]);

  const faltan = grupos.filter((g) => !elegidos[g.inventoryId]).map((g) => g.almacen);

  return (
    <Modal open={open} onClose={onClose} title="¿A quién se le compra?" className="max-w-md">
      <div className="space-y-5">
        <p className="text-sm text-muted-foreground">Un proveedor por almacén.</p>
        {provs === null ? (
          <p role="status" className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Cargando proveedores…
          </p>
        ) : (
          grupos.map((g) => (
            <Grupo
              key={g.inventoryId}
              grupo={g}
              provs={provs}
              elegido={provs.find((p) => p.id === elegidos[g.inventoryId]) ?? null}
              ultimo={ultimos[g.inventoryId] ?? null}
              onElegir={(p) => {
                setProvs((ps) => [...(ps ?? []).filter((x) => x.id !== p.id), p].sort((a, b) => a.nombre.localeCompare(b.nombre, "es")));
                onElegir(g.inventoryId, p.id);
              }}
            />
          ))
        )}

        <div className="space-y-3 border-t border-border pt-4">
          <p className="text-sm text-muted-foreground">Al cobrar, cada proveedor recibe su pedido por WhatsApp desde el número de la refaccionaria.</p>
          <div className="flex items-baseline justify-between">
            <span className="text-[15px] font-semibold">Total de la venta</span>
            <span className="text-2xl font-bold tabular-nums">{formatMXN(total)}</span>
          </div>
          <Button className="h-12 w-full rounded-xl text-base" onClick={onSeguir} disabled={provs === null || faltan.length > 0}>
            {faltan.length ? `Falta el proveedor de ${faltan.join(" y ")}` : credito ? "Registrar crédito" : "Seguir a cobrar"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function Grupo({
  grupo,
  provs,
  elegido,
  ultimo,
  onElegir,
}: {
  grupo: GrupoCompra;
  provs: ProveedorPos[];
  elegido: ProveedorPos | null;
  ultimo: string | null;
  onElegir: (p: ProveedorPos) => void;
}) {
  const [abierto, setAbierto] = useState(!elegido && !ultimo);
  const [nombre, setNombre] = useState("");
  const [telefono, setTelefono] = useState("");
  const [guardando, start] = useTransition();

  function elegir(p: ProveedorPos) {
    // Without a WhatsApp there is no order to send: ask for it right here.
    if (!p.telefono) return setNombre(p.nombre);
    onElegir(p);
    setAbierto(false);
  }
  function agregar() {
    start(async () => {
      const r = await guardarProveedor(nombre, telefono);
      if (!r.ok) return void toast.error(r.error);
      setNombre("");
      setTelefono("");
      onElegir(r.data);
      setAbierto(false);
    });
  }

  return (
    <section className="space-y-2">
      <div>
        <h3 className="text-sm font-semibold">{grupo.almacen}</h3>
        <p className="text-xs text-muted-foreground">{lista(grupo.piezas)}</p>
      </div>
      <button
        type="button"
        aria-expanded={abierto}
        onClick={() => setAbierto((v) => !v)}
        className={cn(
          "flex min-h-14 w-full cursor-pointer items-center justify-between gap-3 rounded-xl border-2 bg-background px-3.5 py-2 text-left",
          elegido ? "border-foreground" : "border-dashed border-amber-600",
        )}
      >
        <span className="min-w-0">
          <span className="block truncate text-[15px] font-semibold">{elegido?.nombre ?? "Elige proveedor"}</span>
          <span className="block text-xs text-muted-foreground">
            {!elegido
              ? "Es la primera vez que compras de aquí"
              : `${tel(elegido.telefono)} · ${elegido.id === ultimo ? "el último que usaste" : "se guarda para la próxima"}`}
          </span>
        </span>
        <span className="shrink-0 text-sm font-medium underline underline-offset-2">{abierto ? "Cerrar" : elegido ? "Cambiar" : "Ver lista"}</span>
      </button>
      {abierto && (
        <div className="overflow-hidden rounded-xl border border-border">
          <div className="max-h-56 overflow-y-auto">
            {provs
              .filter((p) => p.id !== elegido?.id)
              .map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => elegir(p)}
                  className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 border-b border-border px-3.5 text-left text-sm hover:bg-muted"
                >
                  <span className="truncate font-medium">{p.nombre}</span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{tel(p.telefono)}</span>
                </button>
              ))}
          </div>
          <form
            className="space-y-2 p-3"
            onSubmit={(e) => {
              e.preventDefault();
              agregar();
            }}
          >
            <Input aria-label="Nombre del proveedor" placeholder="Proveedor nuevo" value={nombre} onChange={(e) => setNombre(e.target.value)} className="h-11 text-base sm:text-sm" />
            <div className="flex gap-2">
              <Input
                aria-label="WhatsApp del proveedor"
                placeholder="WhatsApp, 10 dígitos"
                inputMode="tel"
                value={telefono}
                onChange={(e) => setTelefono(e.target.value)}
                className="h-11 text-base sm:text-sm"
              />
              <Button type="submit" variant="secondary" className="h-11 shrink-0" loading={guardando} disabled={nombre.trim().length < 2 || telefono.replace(/\D/g, "").length < 10}>
                Agregar
              </Button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}

/** On the receipt: what was ordered and whether each WhatsApp went out. */
export function PedidosDeVenta({ saleId }: { saleId: string }) {
  const [pedidos, setPedidos] = useState<PedidoProveedor[] | null>(null);
  const [fallo, setFallo] = useState<string | null>(null);
  const [enviando, start] = useTransition();

  function mandar() {
    start(async () => {
      try {
        const r = await mandarPedidosDeVenta(saleId);
        setFallo(r.ok ? null : r.error);
        if (r.ok) setPedidos(r.data);
      } catch {
        setFallo("Sin conexión");
      }
    });
  }
  // Once per sale; the server refuses to send the same order twice.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(mandar, [saleId]);

  const sinEnviar = pedidos?.filter((p) => !p.enviado) ?? [];
  const n = pedidos?.reduce((s, p) => s + p.piezas.reduce((k, x) => k + x.qty, 0), 0) ?? 0;

  return (
    <section aria-live="polite" className="mb-3 space-y-2.5 rounded-2xl border border-border bg-background p-4 shadow-pop">
      <h2 className="text-sm font-semibold">
        Pedido a proveedores{n > 0 && ` · ${n} ${n === 1 ? "pieza" : "piezas"}`}
      </h2>
      {!pedidos && !fallo && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Enviando por WhatsApp…
        </p>
      )}
      {pedidos?.map((p) => (
        <div key={p.compraId} className="flex items-start justify-between gap-3 text-sm">
          <div className="min-w-0">
            <p className="font-semibold">{p.proveedor}</p>
            <p className="text-xs text-muted-foreground">
              {lista(p.piezas)}
              {p.almacen && ` · ${p.almacen}`}
            </p>
          </div>
          <span
            className={cn(
              "shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold",
              p.enviado ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300" : "bg-red-50 text-red-800 dark:bg-red-950/40 dark:text-red-300",
            )}
          >
            {p.enviado ? "WhatsApp enviado" : "No se envió"}
          </span>
        </div>
      ))}
      {(fallo || sinEnviar.length > 0) && (
        <div className="space-y-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
          <p>
            La venta y la compra sí quedaron guardadas. Falta avisarle{" "}
            {sinEnviar.length ? `a ${sinEnviar.map((p) => p.proveedor).join(" y ")}. ${sinEnviar[0].error ?? ""}` : "al proveedor."}
          </p>
          <div className="flex gap-2">
            <Button variant="secondary" className="h-10 flex-1" onClick={mandar} loading={enviando}>
              Reintentar
            </Button>
            {sinEnviar.length > 0 && (
              <Button
                variant="secondary"
                className="h-10 flex-1"
                onClick={() =>
                  navigator.clipboard
                    .writeText(sinEnviar.map((p) => p.texto).join("\n\n"))
                    .then(() => toast.success("Pedido copiado"))
                    .catch(() => toast.error("No se pudo copiar"))
                }
              >
                Copiar pedido
              </Button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
