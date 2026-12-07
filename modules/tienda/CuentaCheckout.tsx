"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { Check, Loader2, MessageCircle } from "lucide-react";
import { formatPrecio } from "@/lib/money";
import { cn } from "@/lib/utils";
import { iniciarEntrada, revisarEntrada, salirCuenta, type Cuenta } from "./cuenta-actions";
import type { ClienteCuenta } from "./cuenta";

const caja = "rounded-2xl border border-border bg-background p-4";
const input =
  "h-12 w-full rounded-xl border border-border bg-background px-3 text-base text-foreground outline-hidden placeholder:text-muted-foreground/70 focus:border-foreground focus:ring-4 focus:ring-foreground/10";

/**
 * Not logged in: the customer types their WhatsApp, we show a code and open
 * WhatsApp with it pre-written; they send it to us and this card logs them in
 * by itself (the webhook verifies the sender).
 */
export function EntrarCuenta({
  onListo,
  pie = "¿No tienes cuenta? Sigue abajo y paga de contado.",
}: {
  onListo: (c: Cuenta) => void;
  /** The line under the form; the checkout's default points at paying as a guest. */
  pie?: string;
}) {
  const [tel, setTel] = useState("");
  const [codigo, setCodigo] = useState<string | null>(null);
  const [wa, setWa] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pidiendo, start] = useTransition();

  // Wait for the message. Every 3 s while the code lives.
  useEffect(() => {
    if (!codigo) return;
    let vivo = true;
    const t = setInterval(async () => {
      const r = await revisarEntrada().catch(() => null);
      if (!vivo || !r) return;
      if (r.estado === "listo") {
        clearInterval(t);
        onListo(r.cuenta);
      } else if (r.estado === "vencido") {
        clearInterval(t);
        setCodigo(null);
        setError("El código venció. Pide otro.");
      }
    }, 3000);
    return () => {
      vivo = false;
      clearInterval(t);
    };
  }, [codigo, onListo]);

  function pedir() {
    setError(null);
    start(async () => {
      const r = await iniciarEntrada(tel);
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setCodigo(r.codigo);
      setWa(r.wa);
      window.open(r.wa, "_blank", "noopener");
    });
  }

  return (
    <section className={cn(caja, "border-2 border-foreground")}>
      <h2 className="text-[15px] font-semibold text-foreground">¿Ya eres cliente de Ruli? Entra</h2>
      <p className="mt-0.5 text-[13px] text-muted-foreground">
        Con tu WhatsApp registrado: ves tu precio de cliente y puedes pagar a crédito.
      </p>

      {!codigo ? (
        <div className="mt-3 flex flex-wrap items-end gap-2.5">
          <label className="block min-w-56 flex-1">
            <span className="mb-1 block text-[13px] font-medium text-muted-foreground">Tu WhatsApp</span>
            <input
              value={tel}
              onChange={(e) => setTel(e.target.value)}
              inputMode="tel"
              autoComplete="tel"
              placeholder="10 dígitos"
              className={input}
            />
          </label>
          <button
            type="button"
            onClick={pedir}
            disabled={pidiendo || tel.replace(/\D/g, "").length < 10}
            className="inline-flex h-12 cursor-pointer items-center gap-2 rounded-xl bg-foreground px-4 text-sm font-semibold text-background disabled:cursor-not-allowed disabled:opacity-40"
          >
            {pidiendo ? <Loader2 className="h-4 w-4 animate-spin" /> : <MessageCircle className="h-4 w-4" />}
            Entrar con WhatsApp
          </button>
        </div>
      ) : (
        <div className="mt-3 space-y-2.5">
          <p className="text-sm text-foreground">
            Manda este código a nuestro WhatsApp <b>desde tu número</b>:
          </p>
          <p className="text-3xl font-semibold tracking-[0.25em] tabular-nums text-foreground">{codigo}</p>
          <div className="flex flex-wrap items-center gap-3">
            <a
              href={wa ?? "#"}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-11 items-center gap-2 rounded-xl bg-foreground px-4 text-sm font-semibold text-background"
            >
              <MessageCircle className="h-4 w-4" />
              Abrir WhatsApp
            </a>
            <span className="inline-flex items-center gap-2 text-[13px] text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Esperando tu mensaje…
            </span>
          </div>
        </div>
      )}
      {error && <p className="mt-2 text-xs text-red-700">{error}</p>}
      <p className="mt-3 text-[13px] text-muted-foreground">{pie}</p>
    </section>
  );
}

/** Logged in: who they buy as, and the switch when the number is in several. */
export function CuentaActiva({
  clientes,
  elegido,
  onElegir,
  onSalir,
}: {
  clientes: ClienteCuenta[];
  elegido: ClienteCuenta;
  onElegir: (id: string) => void;
  onSalir: () => void;
}) {
  return (
    <section className={cn(caja, "flex flex-wrap items-center gap-3.5")}>
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-green-50 text-green-700">
        <Check className="h-5 w-5" />
      </span>
      <div className="min-w-52 flex-1">
        <p className="text-sm font-semibold text-foreground">
          Compras como {elegido.nombre}
          {elegido.numero != null && ` · #${elegido.numero}`}
        </p>
        <p className="text-[13px] text-muted-foreground">
          {elegido.descuento_pct > 0 ? `Tu precio de cliente: −${elegido.descuento_pct}% ` : "Tu cuenta de cliente "}
          {elegido.credito ? "· compras a crédito" : "· de contado"}
          {" · "}
          <a href="/tienda/cuenta" className="font-medium text-foreground underline">
            Mi cuenta
          </a>
        </p>
      </div>
      {clientes.length > 1 && (
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          A nombre de
          <select
            value={elegido.id}
            onChange={(e) => onElegir(e.target.value)}
            className="h-10 rounded-xl border border-border bg-background px-2.5 text-sm font-medium text-foreground"
          >
            {clientes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.nombre}
              </option>
            ))}
          </select>
        </label>
      )}
      <button
        type="button"
        onClick={async () => {
          await salirCuenta();
          onSalir();
        }}
        className="h-10 cursor-pointer text-[13px] font-medium text-muted-foreground underline"
      >
        Salir
      </button>
    </section>
  );
}

/** Credit or cash, for a customer who has credit. */
export function ElegirPago({ credito, onCambio }: { credito: boolean; onCambio: (c: boolean) => void }) {
  const op = (on: boolean) =>
    cn(
      "min-h-[72px] w-full cursor-pointer rounded-xl bg-background px-3.5 py-3 text-left transition-colors",
      on ? "ring-2 ring-foreground" : "ring-1 ring-border hover:ring-foreground/40",
    );
  return (
    <div role="radiogroup" aria-label="Forma de pago" className="grid grid-cols-2 gap-2.5">
      <button type="button" role="radio" aria-checked={credito} onClick={() => onCambio(true)} className={op(credito)}>
        <span className="block text-[15px] font-semibold text-foreground">A mi crédito</span>
        <span className="text-xs text-muted-foreground">Firmas y pagas después</span>
      </button>
      <button type="button" role="radio" aria-checked={!credito} onClick={() => onCambio(false)} className={op(!credito)}>
        <span className="block text-[15px] font-semibold text-foreground">De contado</span>
        <span className="text-xs text-muted-foreground">Tarjeta, SPEI o transferencia</span>
      </button>
    </div>
  );
}

/** What's left of their credit, the signature and the consent. */
export function PagoCredito({
  cliente,
  total,
  onFirma,
  acepto,
  setAcepto,
}: {
  cliente: ClienteCuenta;
  total: number;
  onFirma: (png: string | null) => void;
  acepto: boolean;
  setAcepto: (v: boolean) => void;
}) {
  const c = cliente.credito!;
  const disponible = c.limite_cents != null ? Math.max(0, c.limite_cents - c.deuda_cents) : null;
  const usado = c.limite_cents ? Math.min(100, Math.round((c.deuda_cents / c.limite_cents) * 100)) : 0;
  const vence = new Date(Date.now() + c.dias * 86_400_000).toLocaleDateString("es-MX", {
    day: "numeric",
    month: "long",
  });

  // Not an encargado: the server sends no amounts, and none are shown.
  if (!cliente.encargado && c.bloqueo)
    return (
      <div className="rounded-xl bg-amber-50 p-3.5 text-[13px] leading-relaxed text-amber-800">
        <p className="font-semibold">No se puede cargar a la cuenta</p>
        <p className="mt-1">Pide a un encargado de {cliente.nombre} que lo revise, o paga este pedido de contado.</p>
      </div>
    );

  if (c.bloqueo || (disponible != null && disponible < total))
    return (
      <div className="rounded-xl bg-amber-50 p-3.5 text-[13px] leading-relaxed text-amber-800">
        <p className="font-semibold">
          {c.bloqueo ? "Tu crédito está pausado" : `Te quedan ${formatPrecio(disponible ?? 0)} de crédito`}
        </p>
        <p className="mt-1">
          {c.bloqueo
            ? "Liquida lo vencido y se reactiva, o paga este pedido de contado."
            : `Este pedido es de ${formatPrecio(total)}. Abona a tu cuenta, quita piezas o paga de contado.`}
        </p>
      </div>
    );

  return (
    <div className="space-y-3.5">
      <div className="space-y-2 rounded-xl bg-green-50 p-3.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <b className="text-sm text-green-800">
            {disponible != null
              ? `Disponible ${formatPrecio(disponible)}`
              : cliente.encargado
                ? "Crédito activo"
                : `Se carga a la cuenta de ${cliente.nombre}`}
          </b>
          {c.limite_cents != null && (
            <span className="text-[13px] text-green-900/80">
              de {formatPrecio(c.limite_cents)} · debes {formatPrecio(c.deuda_cents)}
            </span>
          )}
        </div>
        {c.limite_cents != null && (
          <div className="h-2 rounded-full bg-green-200">
            <div className="h-2 rounded-full bg-green-700" style={{ width: `${usado}%` }} />
          </div>
        )}
        <p className="text-[13px] text-green-900/80">
          Este pedido vence el {vence} ({c.dias} días).
        </p>
      </div>
      <PadFirma onFirma={onFirma} />
      <label className="flex items-start gap-2.5 text-[13px] text-foreground">
        <input
          type="checkbox"
          checked={acepto}
          onChange={(e) => setAcepto(e.target.checked)}
          className="mt-0.5 h-[18px] w-[18px] accent-foreground"
        />
        Acepto que se cargue {formatPrecio(total)} a la cuenta de {cliente.nombre} y pagarlo a más tardar el {vence}.
      </label>
    </div>
  );
}

/** Finger or mouse signature; reports a PNG data URL, or null when cleared. */
function PadFirma({ onFirma }: { onFirma: (png: string | null) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const dibujando = useRef(false);
  const trazo = useRef(false); // state lags a render; the pointer-up needs it now
  const [vacio, setVacio] = useState(true);

  useEffect(() => {
    const cv = ref.current!;
    const r = cv.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    cv.width = r.width * dpr;
    cv.height = r.height * dpr;
    const ctx = cv.getContext("2d")!;
    ctx.scale(dpr, dpr);
    ctx.lineWidth = 2.4;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#1e2226";
  }, []);

  const punto = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top] as const;
  };

  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between">
        <span className="text-sm font-semibold text-foreground">Firma para cargarlo a tu cuenta</span>
        <button
          type="button"
          onClick={() => {
            const cv = ref.current!;
            cv.getContext("2d")!.clearRect(0, 0, cv.width, cv.height);
            trazo.current = false;
            setVacio(true);
            onFirma(null);
          }}
          className="h-9 cursor-pointer text-[13px] font-medium text-muted-foreground underline"
        >
          Borrar
        </button>
      </div>
      <div className="relative h-36 rounded-xl border-[1.5px] border-dashed border-border bg-muted/40">
        <canvas
          ref={ref}
          aria-label="Recuadro para firmar"
          className="absolute inset-0 h-full w-full touch-none"
          onPointerDown={(e) => {
            dibujando.current = true;
            e.currentTarget.setPointerCapture(e.pointerId);
            const ctx = e.currentTarget.getContext("2d")!;
            const [x, y] = punto(e);
            ctx.beginPath();
            ctx.moveTo(x, y);
          }}
          onPointerMove={(e) => {
            if (!dibujando.current) return;
            const ctx = e.currentTarget.getContext("2d")!;
            const [x, y] = punto(e);
            ctx.lineTo(x, y);
            ctx.stroke();
            if (!trazo.current) {
              trazo.current = true;
              setVacio(false);
            }
          }}
          onPointerUp={(e) => {
            dibujando.current = false;
            if (trazo.current) onFirma(e.currentTarget.toDataURL("image/png"));
          }}
        />
        <div className="pointer-events-none absolute inset-x-4 bottom-7 border-t border-border" />
        {vacio && (
          <span className="pointer-events-none absolute bottom-2 left-4 text-xs text-muted-foreground">
            Firma con el dedo o el mouse
          </span>
        )}
      </div>
    </div>
  );
}
