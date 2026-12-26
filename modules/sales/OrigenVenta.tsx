"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { origenDeVenta, type OrigenPieza } from "./origen-actions";

/** On a sale: the almacén each piece left and, if it was bought for it, the order. */
export function OrigenVenta({ saleId }: { saleId: string }) {
  const [filas, setFilas] = useState<OrigenPieza[] | null>(null);
  const [fallo, setFallo] = useState(false);

  useEffect(() => {
    let vivo = true;
    setFilas(null);
    setFallo(false);
    origenDeVenta(saleId)
      .then((f) => vivo && setFilas(f))
      .catch(() => vivo && setFallo(true));
    return () => {
      vivo = false;
    };
  }, [saleId]);

  if (filas?.length === 0) return null;
  return (
    <section>
      <h3 className="mb-1.5 text-[15px] font-semibold">De dónde salió</h3>
      {!filas ? (
        <p role="status" className="text-sm text-muted-foreground">
          {fallo ? "No se pudo leer. Cierra y vuelve a abrir la venta." : "Buscando…"}
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border text-sm">
          {filas.map((f, i) => (
            <li key={i} className="px-4 py-3">
              <p className="font-medium">{f.almacen}</p>
              <p className="text-xs text-muted-foreground">
                {f.qty} × {f.nombre}
              </p>
              {f.cardex && (
                <Link href={f.cardex} className="mt-1.5 inline-block font-medium underline underline-offset-2">
                  Ver cárdex
                </Link>
              )}
              {f.compra && (
                <p className="mt-1.5 flex flex-wrap items-center gap-2">
                  <span>
                    Se compró a {f.compra.proveedor} ·{" "}
                    {f.compra.href ? (
                      <Link href={f.compra.href} className="font-medium underline underline-offset-2">
                        Ver compra {f.compra.folio}
                      </Link>
                    ) : (
                      f.compra.folio
                    )}
                  </span>
                  <Badge tone={f.compra.estado === "Recogida" ? "success" : "warning"}>{f.compra.estado}</Badge>
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
