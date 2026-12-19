"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import {
  Store,
  ChevronsUpDown,
  Search,
  UserPlus,
  User,
  Plus,
  Check,
  ArrowLeft,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { PhoneField } from "./PhoneField";
import { crearCliente, agregarPersona } from "./actions";
import { unwrap } from "@/lib/errors";
import { MARCA } from "@/lib/marca";

// Customer numbers are Refaccionaria Ruli's way of naming clients.
const RULI = MARCA.id === "ruli";

/** One number inside a customer: the mechanic who asks, not the workshop. */
export type Persona = { telefono: string; nombre: string | null };

export type PickerCustomer = {
  id: string;
  nombre: string;
  telefono: string;
  is_system: boolean;
  /** Número de cliente; the list is searchable by it when the page selects it. */
  numero?: number | null;
  /** Every number of the customer, the principal first. When the page sends
   *  them (Ruli's till), a customer with several asks "¿quién pide?". */
  telefonos?: Persona[];
};

// Sale customer selector: defaults to the walk-in "Mostrador", searches
// existing customers, and registers a new one inline (name + country-code
// phone) without leaving the sale.
export function CustomerPicker({
  customers,
  value,
  persona = null,
  onChange,
  placeholder = "Elegir cliente",
  excludeSystem = false,
  openUp = true,
}: {
  customers: PickerCustomer[];
  value: PickerCustomer | null;
  /** The number the sale is made out to, when the customer has several. */
  persona?: Persona | null;
  onChange: (c: PickerCustomer, persona?: Persona | null) => void;
  placeholder?: string;
  excludeSystem?: boolean;
  openUp?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"list" | "new" | "quien" | "otro">("list");
  // The customer whose numbers are on screen ("¿quién pide?").
  const [quien, setQuien] = useState<PickerCustomer | null>(null);
  const [q, setQ] = useState("");
  const [list, setList] = useState<PickerCustomer[]>(customers);
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // The list is rendered in a portal: inside the cart panel it was clipped by
  // that panel's own scroll box, and the search box at the top of the dropdown
  // was the half that got cut off. Fixed coordinates, measured from the
  // trigger, so no ancestor can crop or stack over it.
  const [caja, setCaja] = useState<{ left: number; width: number; top?: number; bottom?: number; alto: number } | null>(null);

  const medir = useCallback(() => {
    const el = rootRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const margen = 8;
    const abajo = window.innerHeight - r.bottom - margen;
    const arriba = r.top - margen;
    // Open where it fits; when both are tight, take the roomier side.
    const haciaArriba = openUp ? arriba > 220 || arriba >= abajo : arriba > abajo && abajo < 220;
    setCaja({
      left: Math.max(8, Math.min(r.left, window.innerWidth - r.width - 8)),
      width: r.width,
      ...(haciaArriba
        ? { bottom: Math.max(8, window.innerHeight - r.top + margen) }
        : { top: r.bottom + margen }),
      alto: Math.min(420, Math.max(180, haciaArriba ? arriba : abajo)),
    });
  }, [openUp]);

  useLayoutEffect(() => {
    if (!open) return;
    medir();
    // Capture phase: the panel this lives in scrolls, and so does the page.
    window.addEventListener("scroll", medir, true);
    window.addEventListener("resize", medir);
    return () => {
      window.removeEventListener("scroll", medir, true);
      window.removeEventListener("resize", medir);
    };
  }, [open, medir]);

  useEffect(() => setList(customers), [customers]);

  useEffect(() => {
    if (!open) return;
    function onDoc(e: MouseEvent) {
      const t = e.target as Node;
      if (rootRef.current?.contains(t) || panelRef.current?.contains(t)) return;
      setOpen(false);
    }
    function onEsc(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onEsc);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onEsc);
    };
  }, [open]);

  const filtered = useMemo(() => {
    const base = excludeSystem ? list.filter((c) => !c.is_system) : list;
    const s = q.trim().toLowerCase();
    if (!s) return base;
    const tokens = s.split(/\s+/).filter(Boolean);
    return base.filter((c) => {
      const hay = `${c.numero != null ? `#${c.numero} ${c.numero} ` : ""}${c.nombre} ${c.telefono}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  }, [q, list, excludeSystem]);

  // People inside customers, found by their own name or number. Only where a
  // customer has several: with one number the customer row already is it.
  const personas = useMemo(() => {
    const tokens = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!tokens.length) return [];
    return list
      .filter((c) => !c.is_system && (c.telefonos?.length ?? 0) > 1)
      .flatMap((c) =>
        c.telefonos!
          .filter((p) => {
            const propio = `${p.nombre ?? ""} ${p.telefono}`.toLowerCase();
            const hay = `${propio} ${c.nombre.toLowerCase()}`;
            return tokens.some((t) => propio.includes(t)) && tokens.every((t) => hay.includes(t));
          })
          .map((p) => ({ c, p })),
      )
      .slice(0, 20);
  }, [q, list]);

  function pick(c: PickerCustomer, p?: Persona) {
    const tels = c.telefonos ?? [];
    // Several numbers and none chosen: ask who is ordering first.
    if (!p && tels.length > 1) {
      setQuien(c);
      setView("quien");
      setQ("");
      return;
    }
    onChange(c, p ?? tels[0] ?? null);
    setOpen(false);
    setQ("");
    setView("list");
  }

  function close() {
    setOpen(false);
    setQ("");
    setView("list");
  }

  return (
    <div className="relative" ref={rootRef}>
      <button
        type="button"
        onClick={() => {
          // Reopening on a customer with several numbers goes straight to its
          // people: changing who ordered is the likelier reason to come back.
          const varios = !!value && (value.telefonos?.length ?? 0) > 1;
          if (!open) {
            setQuien(varios ? value : null);
            setView(varios ? "quien" : "list");
          }
          setOpen((o) => !o);
        }}
        aria-label="Elegir cliente"
        className="flex h-11 w-full items-center gap-2 rounded-lg border border-border bg-background px-3 text-left text-sm transition-colors hover:border-ring/40 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-ring/40"
      >
        <span
          className={cn(
            "flex h-6 w-6 shrink-0 items-center justify-center rounded-md",
            value && !value.is_system
              ? "bg-accent-soft text-accent"
              : "bg-muted text-muted-foreground",
          )}
        >
          <Store className="h-3.5 w-3.5" />
        </span>
        <span
          className={cn(
            "min-w-0 flex-1 truncate",
            value ? "font-medium" : "text-muted-foreground",
          )}
        >
          {value ? (persona?.nombre ? `${persona.nombre} · ${value.nombre}` : value.nombre) : placeholder}
        </span>
        {value && !value.is_system && (persona?.telefono || value.telefono) && (
          <span className="shrink-0 text-xs text-muted-foreground">
            {persona?.telefono || value.telefono}
          </span>
        )}
        <ChevronsUpDown className="h-4 w-4 shrink-0 text-muted-foreground" />
      </button>

      {open &&
        caja &&
        createPortal(
        <div
          ref={panelRef}
          style={{
            position: "fixed",
            left: caja.left,
            width: caja.width,
            top: caja.top,
            bottom: caja.bottom,
            maxHeight: caja.alto,
          }}
          // A drawer dismisses itself on an outside press, and this panel IS
          // outside its popup: without stopping the press, picking a customer
          // closed the cart sheet underneath.
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          className="z-90 flex flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl"
        >
          {view === "list" ? (
            <>
              <div className="shrink-0 border-b border-border p-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                    placeholder="Buscar por número, nombre o teléfono…"
                    className="h-9 pl-8"
                    autoFocus
                  />
                </div>
              </div>
              <ul className="min-h-0 flex-1 overflow-auto py-1">
                {personas.length > 0 && (
                  <li className="px-3 pt-1.5 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Personas</li>
                )}
                {personas.map(({ c, p }) => (
                  <li key={`${c.id}:${p.telefono}`}>
                    <button
                      type="button"
                      onClick={() => pick(c, p)}
                      className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm transition-colors hover:bg-muted/60"
                    >
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent">
                        <User className="h-3.5 w-3.5" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">
                          {p.nombre ? `${p.nombre} · ${c.nombre}` : c.nombre}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">{p.telefono}</span>
                      </span>
                    </button>
                  </li>
                ))}
                {personas.length > 0 && filtered.length > 0 && (
                  <li className="px-3 pt-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Clientes</li>
                )}
                {filtered.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => pick(c)}
                      className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm transition-colors hover:bg-muted/60"
                    >
                      <span
                        className={cn(
                          "flex h-6 w-6 shrink-0 items-center justify-center rounded-md",
                          c.is_system
                            ? "bg-muted text-muted-foreground"
                            : "bg-accent-soft text-accent",
                        )}
                      >
                        <Store className="h-3.5 w-3.5" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">
                          {RULI && c.numero != null && (
                            <span className="mr-1.5 font-mono text-xs text-muted-foreground">#{c.numero}</span>
                          )}
                          {c.nombre}
                        </span>
                        {c.telefono && !c.is_system && (
                          <span className="block truncate text-xs text-muted-foreground">
                            {(c.telefonos?.length ?? 0) > 1 ? `${c.telefonos!.length} números · elegir persona` : c.telefono}
                          </span>
                        )}
                      </span>
                      {value?.id === c.id && (
                        <Check className="h-4 w-4 shrink-0 text-accent" />
                      )}
                    </button>
                  </li>
                ))}
                {filtered.length === 0 && personas.length === 0 && (
                  <li className="px-3 py-4 text-center text-xs text-muted-foreground">
                    Sin coincidencias
                  </li>
                )}
              </ul>
              <div className="shrink-0 border-t border-border p-1.5">
                <button
                  type="button"
                  onClick={() => setView("new")}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-sm font-medium text-accent transition-colors hover:bg-accent-soft"
                >
                  <UserPlus className="h-4 w-4" />
                  Nuevo cliente
                </button>
              </div>
            </>
          ) : view === "quien" && quien ? (
            <>
              <div className="flex shrink-0 items-center gap-1.5 border-b border-border p-2.5">
                <button
                  type="button"
                  onClick={() => setView("list")}
                  aria-label="Volver a la lista"
                  className="cursor-pointer rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <ArrowLeft className="h-4 w-4" />
                </button>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{quien.nombre}</span>
                  <span className="block text-xs text-muted-foreground">¿Quién pide?</span>
                </span>
              </div>
              <ul className="min-h-0 flex-1 overflow-auto py-1">
                {(quien.telefonos ?? []).map((p, i) => (
                  <li key={p.telefono}>
                    <button
                      type="button"
                      onClick={() => pick(quien, p)}
                      className="flex min-h-11 w-full items-center gap-2 px-3 py-2.5 text-left text-sm transition-colors hover:bg-muted/60"
                    >
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent">
                        <User className="h-3.5 w-3.5" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">
                          {p.nombre || "Sin nombre"}
                          {i === 0 && <span className="ml-1.5 text-xs font-normal text-muted-foreground">principal</span>}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">{p.telefono}</span>
                      </span>
                      {value?.id === quien.id && persona?.telefono === p.telefono && (
                        <Check className="h-4 w-4 shrink-0 text-accent" />
                      )}
                    </button>
                  </li>
                ))}
              </ul>
              <div className="shrink-0 border-t border-border p-1.5">
                <button
                  type="button"
                  onClick={() => setView("otro")}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-sm font-medium text-accent transition-colors hover:bg-accent-soft"
                >
                  <Plus className="h-4 w-4" />
                  Otro número
                </button>
              </div>
            </>
          ) : view === "otro" && quien ? (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <OtroNumeroForm
                cliente={quien}
                onCancel={() => setView("quien")}
                onCreated={(p) => {
                  const c = { ...quien, telefonos: [...(quien.telefonos ?? []), p] };
                  setList((l) => l.map((x) => (x.id === c.id ? c : x)));
                  pick(c, p);
                }}
              />
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto">
            <NewCustomerForm
              onCancel={() => setView("list")}
              onClose={close}
              onCreated={(c) => {
                setList((l) => [c, ...l]);
                pick(c);
              }}
            />
            </div>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}

// A number that is not on the customer's file yet (a new mechanic at the
// counter). It is saved to the file so the next sale finds it.
function OtroNumeroForm({
  cliente,
  onCancel,
  onCreated,
}: {
  cliente: PickerCustomer;
  onCancel: () => void;
  onCreated: (p: Persona) => void;
}) {
  const [nombre, setNombre] = useState("");
  const [telefono, setTelefono] = useState("");
  const [pending, start] = useTransition();

  function save() {
    if (!nombre.trim()) return toast.error("Falta el nombre de quien pide");
    if (telefono.replace(/\D/g, "").length < 10) return toast.error("Teléfono: al menos 10 dígitos");
    start(async () => {
      const r = await agregarPersona(cliente.id, telefono, nombre);
      if (!r.ok) return void toast.error(r.error);
      onCreated({ telefono: r.data.telefono, nombre: r.data.etiqueta });
    });
  }

  return (
    <div className="space-y-2.5 p-3">
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onCancel}
          aria-label="Volver"
          className="cursor-pointer rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
        </button>
        <span className="min-w-0 truncate text-sm font-medium">Otro número de {cliente.nombre}</span>
      </div>
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-muted-foreground">Nombre de quien pide</span>
        <Input value={nombre} onChange={(e) => setNombre(e.target.value)} placeholder="Ej. Beto" autoFocus />
      </label>
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-muted-foreground">Teléfono / WhatsApp</span>
        <PhoneField value={telefono} onChange={setTelefono} />
      </label>
      <p className="text-xs text-muted-foreground">Se guarda en la ficha del cliente.</p>
      <div className="flex justify-end gap-2 pt-1">
        <Button variant="ghost" size="sm" onClick={onCancel} disabled={pending}>
          Cancelar
        </Button>
        <Button size="sm" onClick={save} loading={pending}>
          Guardar y usar
        </Button>
      </div>
    </div>
  );
}

function NewCustomerForm({
  onCancel,
  onClose,
  onCreated,
}: {
  onCancel: () => void;
  onClose: () => void;
  onCreated: (c: PickerCustomer) => void;
}) {
  const [numero, setNumero] = useState("");
  const [nombre, setNombre] = useState("");
  const [telefono, setTelefono] = useState("");
  const [pending, start] = useTransition();

  function save() {
    if (!nombre.trim()) return toast.error("Falta el nombre");
    if (telefono.replace(/\D/g, "").length < 10)
      return toast.error("Teléfono: al menos 10 dígitos");
    start(async () => {
      try {
        const { id } = unwrap(await crearCliente({
          nombre,
          telefono,
          email: null,
          descuento_pct: 0,
          tipo: "publico",
          notas: null,
          credito_dias: null,
          credito_limite_cents: null,
          ...(RULI && numero ? { numero: Number(numero) } : {}),
        }));
        toast.success("Cliente registrado");
        onCreated({ id, nombre: nombre.trim(), telefono, is_system: false, numero: numero ? Number(numero) : null });
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Error al registrar");
      }
    });
  }

  return (
    <div className="space-y-2.5 p-3">
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onCancel}
          aria-label="Volver a la lista"
          className="cursor-pointer rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
        </button>
        <span className="text-sm font-medium">Nuevo cliente</span>
      </div>
      {RULI && (
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-muted-foreground">
            Número de cliente
          </span>
          <Input
            value={numero}
            onChange={(e) => setNumero(e.target.value.replace(/\D/g, "").slice(0, 8))}
            inputMode="numeric"
            placeholder="Vacío = el siguiente"
            autoFocus
          />
        </label>
      )}
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-muted-foreground">
          Nombre
        </span>
        <Input
          value={nombre}
          onChange={(e) => setNombre(e.target.value)}
          placeholder="Nombre o taller"
          autoFocus={!RULI}
        />
      </label>
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-muted-foreground">
          Teléfono / WhatsApp
        </span>
        <PhoneField value={telefono} onChange={setTelefono} />
      </label>
      <div className="flex justify-end gap-2 pt-1">
        <Button variant="ghost" size="sm" onClick={onClose} disabled={pending}>
          Cancelar
        </Button>
        <Button size="sm" onClick={save} loading={pending}>
          Guardar y usar
        </Button>
      </div>
    </div>
  );
}
