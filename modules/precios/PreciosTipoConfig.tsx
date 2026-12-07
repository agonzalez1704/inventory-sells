"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Tags, X } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatMXN } from "@/lib/money";
import { NOMBRE_TIPO, TIPOS_CON_PRECIO, type ReglasPrecio, type TipoConPrecio } from "./reglas";
import { buscarPiezas, fijarPrecio, guardarPctTipos, type PiezaPrecio } from "./actions";

const pesos = (s: string) => {
  const n = Number(s.replace(/[$,\s]/g, ""));
  return s.trim() && n > 0 ? Math.round(n * 100) : null;
};

/** Configuración → what each customer type pays. Owner-only. */
export function PreciosTipoConfig({
  reglas,
  piezas,
  clientesPorTipo,
}: {
  reglas: ReglasPrecio;
  piezas: PiezaPrecio[];
  clientesPorTipo: Record<string, number>;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [pct, setPct] = useState<Record<string, string>>(
    Object.fromEntries(TIPOS_CON_PRECIO.map((t) => [t, String(reglas.pct[t] ?? 0)])),
  );
  const [q, setQ] = useState("");
  const [hallazgos, setHallazgos] = useState<PiezaPrecio[]>([]);
  const [extra, setExtra] = useState<PiezaPrecio[]>([]);

  const ejemplo = piezas[0]?.price_cents ?? 161000;
  const cambio = TIPOS_CON_PRECIO.some((t) => Number(pct[t]) !== (reglas.pct[t] ?? 0));
  const filas = [...piezas, ...extra.filter((e) => !piezas.some((p) => p.id === e.id))];

  function guardar() {
    start(async () => {
      const r = await guardarPctTipos(Object.fromEntries(TIPOS_CON_PRECIO.map((t) => [t, Number(pct[t]) || 0])));
      if (!r.ok) return void toast.error(r.error);
      toast.success("Precios por tipo guardados");
      router.refresh();
    });
  }

  function fijar(p: PiezaPrecio, tipo: TipoConPrecio, valor: string) {
    const cents = pesos(valor);
    if (cents === (reglas.fijos[`${p.id}:${tipo}`] ?? null)) return;
    start(async () => {
      const r = await fijarPrecio(p.id, tipo, cents);
      if (!r.ok) return void toast.error(r.error);
      router.refresh();
    });
  }

  function quitar(p: PiezaPrecio) {
    setExtra((xs) => xs.filter((x) => x.id !== p.id));
    if (!TIPOS_CON_PRECIO.some((t) => reglas.fijos[`${p.id}:${t}`])) return;
    start(async () => {
      for (const t of TIPOS_CON_PRECIO) if (reglas.fijos[`${p.id}:${t}`]) await fijarPrecio(p.id, t, null);
      router.refresh();
    });
  }

  async function buscar(v: string) {
    setQ(v);
    setHallazgos(v.trim().length >= 2 ? await buscarPiezas(v) : []);
  }

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-soft text-brand-foreground">
            <Tags className="h-5 w-5" />
          </span>
          <div>
            <h2 className="text-sm font-semibold">Precios por tipo de cliente</h2>
            <p className="text-xs text-muted-foreground">
              Aplica en mostrador, tienda en línea y cotizaciones del agente.
            </p>
          </div>
        </div>
        <Button size="sm" onClick={guardar} loading={pending} disabled={!cambio}>
          Guardar cambios
        </Button>
      </div>

      <div className="mt-4 overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
              <th className="px-3 py-2 font-medium">Tipo</th>
              <th className="px-3 py-2 font-medium">Descuento sobre lista</th>
              <th className="px-3 py-2 font-medium">Ejemplo ({formatMXN(ejemplo)})</th>
              <th className="px-3 py-2 font-medium">Clientes</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-b border-border/60">
              <td className="px-3 py-2">
                <span className="font-medium">Público</span>
                <span className="block text-xs text-muted-foreground">Quien no está dado de alta</span>
              </td>
              <td className="px-3 py-2 text-muted-foreground">Precio de lista</td>
              <td className="px-3 py-2 font-medium">{formatMXN(ejemplo)}</td>
              <td className="px-3 py-2 text-muted-foreground">{clientesPorTipo.publico ?? 0}</td>
            </tr>
            {TIPOS_CON_PRECIO.map((t) => {
              const n = Math.min(100, Math.max(0, Number(pct[t]) || 0));
              return (
                <tr key={t} className="border-b border-border/60 last:border-0">
                  <td className="px-3 py-2 font-medium">{NOMBRE_TIPO[t]}</td>
                  <td className="px-3 py-2">
                    <span className="inline-flex items-center gap-1.5">
                      <Input
                        value={pct[t]}
                        onChange={(e) => setPct((p) => ({ ...p, [t]: e.target.value }))}
                        inputMode="decimal"
                        className="w-20 text-right"
                        aria-label={`Descuento ${NOMBRE_TIPO[t]}`}
                      />
                      <span className="text-muted-foreground">%</span>
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    <span className="font-medium">{formatMXN(Math.round((ejemplo * (100 - n)) / 100))}</span>
                    {n > 0 && <span className="ml-2 text-xs text-muted-foreground line-through">{formatMXN(ejemplo)}</span>}
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">{clientesPorTipo[t] ?? 0}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
        Si la ficha de un cliente trae su propio %, ese manda sobre el de su tipo.
      </p>

      <div className="mt-5">
        <h3 className="text-sm font-semibold">Excepciones por pieza</h3>
        <p className="text-xs text-muted-foreground">Precio exacto para una pieza; gana sobre el %. Vacío = sigue el %.</p>
        <div className="relative mt-2 max-w-md">
          <Input value={q} onChange={(e) => buscar(e.target.value)} placeholder="Agregar pieza: busca por nombre o SKU" />
          {hallazgos.length > 0 && (
            <div className="absolute z-10 mt-1 w-full overflow-hidden rounded-lg border border-border bg-background shadow-lg">
              {hallazgos.map((h) => (
                <button
                  key={h.id}
                  onClick={() => {
                    setExtra((xs) => [...xs, h]);
                    setQ("");
                    setHallazgos([]);
                  }}
                  className="flex w-full cursor-pointer items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-muted"
                >
                  <span className="min-w-0 truncate">
                    {h.name} <span className="text-xs text-muted-foreground">{h.sku}</span>
                  </span>
                  <span className="shrink-0 text-muted-foreground">{formatMXN(h.price_cents)}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {filas.length > 0 && (
          <div className="mt-3 overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <th className="px-3 py-2 font-medium">Pieza</th>
                  <th className="px-3 py-2 font-medium">Lista</th>
                  {TIPOS_CON_PRECIO.map((t) => (
                    <th key={t} className="px-3 py-2 font-medium">{NOMBRE_TIPO[t]}</th>
                  ))}
                  <th />
                </tr>
              </thead>
              <tbody>
                {filas.map((p) => (
                  <tr key={p.id} className="border-b border-border/60 last:border-0">
                    <td className="px-3 py-2">
                      <span className="font-medium">{p.name}</span>
                      <span className="block text-xs text-muted-foreground">{p.sku}</span>
                    </td>
                    <td className="px-3 py-2">{formatMXN(p.price_cents)}</td>
                    {TIPOS_CON_PRECIO.map((t) => {
                      const fijo = reglas.fijos[`${p.id}:${t}`];
                      return (
                        <td key={t} className="px-3 py-2">
                          <Input
                            key={fijo ?? "vacio"}
                            defaultValue={fijo ? String(fijo / 100) : ""}
                            placeholder={`−${reglas.pct[t] ?? 0}%`}
                            inputMode="decimal"
                            className="w-24 text-right"
                            aria-label={`Precio ${NOMBRE_TIPO[t]} de ${p.name}`}
                            onBlur={(e) => fijar(p, t, e.target.value)}
                          />
                        </td>
                      );
                    })}
                    <td className="px-3 py-2">
                      <button
                        onClick={() => quitar(p)}
                        className="cursor-pointer rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                        aria-label={`Quitar ${p.name}`}
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Card>
  );
}
