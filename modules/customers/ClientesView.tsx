"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  Plus,
  Search,
  Users,
  Phone,
  Mail,
  Pencil,
  Archive,
  Percent,
  X,
  Wallet,
  CreditCard,
  Merge,
  MapPin,
  Lock,
  ChevronDown,
} from "lucide-react";
import { MARCA } from "@/lib/marca";
import { unwrap } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/use-confirm";
import { Input, Select } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Badge } from "@/components/ui/badge";
import { formatMXN } from "@/lib/money";
import { SaldoModal } from "./SaldoModal";
import { HistorialCreditoModal } from "@/modules/credito/HistorialCredito";
import { saldoInicialDe, guardarSaldoInicial, type SaldoInicialActual } from "@/modules/credito/actions";
import { ResumenClienteChip } from "./ResumenClienteChip";
import { EmptyState } from "@/components/ui/empty-state";
import {
  crearCliente,
  type SaldoInicial,
  editarCliente,
  fusionarClientes,
  archivarCliente,
  agregarTelefono,
  quitarTelefono,
  etiquetaPrincipal,
  encargadosDe,
  otrosConTelefono,
  type TelefonoLista,
  type Customer,
  type CustomerInput,
  type CustomerPhone,
  type CustomerTipo,
  type FormaPago,
} from "./actions";
import { customerInputSchema, erroresPorCampo, entero, decimal, pesosACentavos } from "./schema";

// Refaccionaria Ruli asked for these (customer number, delivery, who pays,
// how they pay, manual block). Fiable keeps its shorter form.
const RULI = MARCA.id === "ruli";

/** Today in Mexico City as yyyy-mm-dd, the format of <input type="date">. */
const hoyMX = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" });
const sumarDias = (fecha: string, dias: number) => {
  const d = new Date(`${fecha}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
};

const FORMAS: [FormaPago, string][] = [
  ["contado", "Contado"],
  ["contra_entrega", "Contra entrega"],
  ["credito", "Crédito"],
];
const FORMA_LABEL = Object.fromEntries(FORMAS) as Record<FormaPago, string>;

export type InventarioOpcion = { id: string; name: string };

/** A Maps link for whatever was saved: a URL as-is, anything else searched. */
function mapsUrl(u: string): string {
  return /^https?:\/\//i.test(u) ? u : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(u)}`;
}

// Taller exists only in Ruli's database (20261207210000); Fiable keeps three.
const TODOS_TIPOS: [CustomerTipo, string][] = [
  ["publico", "Público"],
  ["mayoreo", "Mayoreo"],
  ["tecnico", "Técnico"],
  ["taller", "Taller"],
];
const TIPOS = RULI ? TODOS_TIPOS : TODOS_TIPOS.filter(([t]) => t !== "taller");
const TIPO_LABEL = Object.fromEntries(TODOS_TIPOS) as Record<CustomerTipo, string>;
const TIPO_TONE: Record<CustomerTipo, "neutral" | "accent" | "warning" | "success"> = {
  publico: "neutral",
  mayoreo: "accent",
  tecnico: "warning",
  taller: "success",
};

function pct(v: number | string): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

export function ClientesView({
  initial,
  saldos = {},
  isAdmin = false,
  puedeCredito = false,
  inventarios = [],
  initialQuery = "",
}: {
  initial: Customer[];
  /** Routes / almacenes a customer can be assigned to. */
  inventarios?: InventarioOpcion[];
  /** Prefills the search (a push "liberar a #1043" lands here). */
  initialQuery?: string;
  /** Store credit by customer id — only those who are owed something. */
  saldos?: Record<string, number>;
  /** Merging moves history between records, so it is the admin's call. */
  isAdmin?: boolean;
  /** Dueño or encargado: credit limits, blocks, initial debt, credit history. */
  puedeCredito?: boolean;
}) {
  const [verSaldo, setVerSaldo] = useState<Customer | null>(null);
  const totalSaldo = Object.values(saldos).reduce((s, n) => s + n, 0);
  const [query, setQuery] = useState(initialQuery);
  const [nuevo, setNuevo] = useState(false);
  const [editar, setEditar] = useState<Customer | null>(null);
  const [fusionar, setFusionar] = useState<Customer | null>(null);

  const filtrados = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return initial;
    const tokens = q.split(/\s+/).filter(Boolean);
    return initial.filter((c) => {
      const extras = (c.customer_phones ?? []).map((p) => p.telefono).join(" ");
      const hay = `${c.numero != null ? `#${c.numero} ${c.numero}` : ""} ${c.nombre} ${c.telefono ?? ""} ${extras} ${c.email ?? ""}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  }, [initial, query]);
  const invNombre = useMemo(() => new Map(inventarios.map((i) => [i.id, i.name])), [inventarios]);

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Clientes</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {initial.length} {initial.length === 1 ? "cliente" : "clientes"} · precio
            especial y seguimiento
          </p>
        </div>
        <Button onClick={() => setNuevo(true)}>
          <Plus className="h-4 w-4" />
          Nuevo cliente
        </Button>
      </div>

      {/* What the shop owes its customers. A liability, so it is stated once
          at the top rather than left to be added up from the badges below. */}
      {totalSaldo > 0 && (
        <Card className="flex flex-wrap items-center justify-between gap-2 p-4">
          <div>
            <p className="text-sm font-medium">Saldo a favor de clientes</p>
            <p className="text-xs text-muted-foreground">
              {Object.keys(saldos).length}{" "}
              {Object.keys(saldos).length === 1 ? "cliente" : "clientes"} · se usa
              al cobrar en el punto de venta
            </p>
          </div>
          <p className="font-mono text-2xl font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
            {formatMXN(totalSaldo)}
          </p>
        </Card>
      )}

      {/* Search */}
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={RULI ? "Buscar por número, nombre, teléfono o correo…" : "Buscar por nombre, teléfono o correo…"}
          className="h-10 pl-9"
        />
      </div>

      {filtrados.length === 0 ? (
        <EmptyState
          icon={Users}
          title={initial.length === 0 ? "Sin clientes" : "Sin resultados"}
          description={
            initial.length === 0
              ? "Registra tu primer cliente para darle precio especial y llevar su seguimiento."
              : "Prueba con otro nombre o teléfono."
          }
        />
      ) : (
        <div className="space-y-2.5">
          {filtrados.map((c) => (
            <ClienteRow
              key={c.id}
              c={c}
              saldo={saldos[c.id] ?? 0}
              ruta={c.inventory_id ? invNombre.get(c.inventory_id) ?? null : null}
              puedeLiberar={RULI ? puedeCredito : isAdmin}
              onEdit={() => setEditar(c)}
              onVerSaldo={() => setVerSaldo(c)}
              onFusionar={isAdmin ? () => setFusionar(c) : undefined}
            />
          ))}
        </div>
      )}

      {verSaldo && (
        <SaldoModal
          customerId={verSaldo.id}
          nombre={verSaldo.nombre}
          saldo={saldos[verSaldo.id] ?? 0}
          onClose={() => setVerSaldo(null)}
        />
      )}
      {nuevo && <ClienteModal inventarios={inventarios} isAdmin={isAdmin} puedeCredito={puedeCredito} onClose={() => setNuevo(false)} />}
      {editar && (
        <ClienteModal cliente={editar} inventarios={inventarios} isAdmin={isAdmin} puedeCredito={puedeCredito} onClose={() => setEditar(null)} />
      )}
      {fusionar && (
        <FusionModal
          base={fusionar}
          candidatos={initial.filter((c) => !c.is_system && c.id !== fusionar.id)}
          onClose={() => setFusionar(null)}
        />
      )}
    </section>
  );
}

function ClienteRow({
  c,
  saldo,
  ruta,
  puedeLiberar,
  onEdit,
  onVerSaldo,
  onFusionar,
}: {
  c: Customer;
  saldo: number;
  /** Name of the route/almacén assigned to this customer. */
  ruta: string | null;
  puedeLiberar: boolean;
  onEdit: () => void;
  onVerSaldo: () => void;
  /** Undefined for anyone who may not merge. */
  onFusionar?: () => void;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [confirmar, dialogoConfirm] = useConfirm();
  const [verResumen, setVerResumen] = useState(false);
  const descuento = pct(c.descuento_pct);

  async function archivar() {
    if (
      !(await confirmar({
        title: `¿Archivar a ${c.nombre}?`,
        description: "Se ocultará de la lista. Su historial se conserva.",
        confirmLabel: "Archivar",
      }))
    )
      return;
    start(async () => {
      try {
        await archivarCliente(c.id, false);
        toast.success("Cliente archivado");
        router.refresh();
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Error al archivar");
      }
    });
  }

  return (
    <Card className="p-4">
      {dialogoConfirm}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-medium">
              {RULI && c.numero != null && (
                <span className="mr-1.5 font-mono text-sm text-muted-foreground">#{c.numero}</span>
              )}
              {c.nombre}
            </p>
            {c.bloqueo_motivo && (
              <span title={c.bloqueo_motivo} className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700 ring-1 ring-inset ring-red-600/20 dark:bg-red-950/40 dark:text-red-300">
                <Lock className="h-3 w-3" />
                Bloqueado
              </span>
            )}
            {RULI && c.forma_pago && <Badge tone="neutral">{FORMA_LABEL[c.forma_pago]}</Badge>}
            {c.is_system ? (
              <Badge tone="neutral">Sistema</Badge>
            ) : (
              <Badge tone={TIPO_TONE[c.tipo]}>{TIPO_LABEL[c.tipo]}</Badge>
            )}
            {saldo > 0 && (
              // Clickable, because the number alone confirms nothing: the next
              // question is always "from what?".
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onVerSaldo();
                }}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700 ring-1 ring-inset ring-emerald-600/20 transition-colors hover:bg-emerald-100 dark:bg-emerald-950/40 dark:text-emerald-300"
              >
                <Wallet className="h-3 w-3" />
                {formatMXN(saldo)} a favor
              </button>
            )}
            {descuento > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300 ring-1 ring-inset ring-emerald-600/20">
                <Percent className="h-3 w-3" />
                {descuento}% desc.
              </span>
            )}
            {(c.credito_dias != null || c.credito_limite_cents != null) && (
              <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 px-2 py-0.5 text-xs font-medium text-sky-700 ring-1 ring-inset ring-sky-600/20 dark:bg-sky-950/40 dark:text-sky-300">
                <CreditCard className="h-3 w-3" />
                {c.credito_limite_cents != null && formatMXN(c.credito_limite_cents)}
                {c.credito_dias != null &&
                  `${c.credito_limite_cents != null ? " · " : ""}${c.credito_dias} días`}
              </span>
            )}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {c.telefono && (
              <a
                href={`https://wa.me/${c.telefono.replace(/\D/g, "")}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 hover:text-foreground"
              >
                <Phone className="h-3.5 w-3.5" />
                {c.telefono}
              </a>
            )}
            {(c.customer_phones ?? []).map((p) => (
              <a
                key={p.id}
                href={`https://wa.me/${p.telefono.replace(/\D/g, "")}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 hover:text-foreground"
              >
                <Phone className="h-3.5 w-3.5" />
                {p.telefono}
                {p.etiqueta && <span className="text-muted-foreground/70">({p.etiqueta})</span>}
              </a>
            ))}
            {c.email && (
              <span className="inline-flex items-center gap-1">
                <Mail className="h-3.5 w-3.5" />
                {c.email}
              </span>
            )}
          </div>
          {RULI && (c.encargado || c.direccion || ruta) && (
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {c.encargado && <span>Paga: {c.encargado}</span>}
              {c.direccion && (
                c.ubicacion ? (
                  <a href={mapsUrl(c.ubicacion)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 hover:text-foreground">
                    <MapPin className="h-3.5 w-3.5" />
                    {c.direccion}
                  </a>
                ) : (
                  <span className="inline-flex items-center gap-1">
                    <MapPin className="h-3.5 w-3.5" />
                    {c.direccion}
                  </span>
                )
              )}
              {ruta && <span>Ruta: {ruta}</span>}
            </div>
          )}
          {c.notas && (
            <p className="mt-1.5 text-xs text-muted-foreground">{c.notas}</p>
          )}
          {!c.is_system && (
            <button
              type="button"
              onClick={() => setVerResumen((v) => !v)}
              className="mt-1.5 cursor-pointer text-xs font-medium text-accent hover:underline"
            >
              {verResumen ? "Ocultar resumen" : "Ver compras y deuda"}
            </button>
          )}
          {verResumen && <ResumenClienteChip customerId={c.id} puedeLiberar={puedeLiberar} className="mt-1.5" />}
        </div>
        {!c.is_system && (
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="sm" onClick={onEdit} disabled={pending}>
              <Pencil className="h-4 w-4" />
              Editar
            </Button>
            {onFusionar && (
              <Button variant="ghost" size="sm" onClick={onFusionar} disabled={pending} title="Combinar con otro registro del mismo cliente">
                <Merge className="h-4 w-4" />
                Combinar
              </Button>
            )}
            <button
              onClick={archivar}
              disabled={pending}
              aria-label="Archivar cliente"
              className="shrink-0 cursor-pointer rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-red-600 dark:text-red-400"
            >
              <Archive className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>
    </Card>
  );
}

function ClienteModal({
  cliente,
  inventarios,
  isAdmin,
  puedeCredito,
  onClose,
}: {
  cliente?: Customer;
  inventarios: InventarioOpcion[];
  isAdmin: boolean;
  puedeCredito: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const esEdit = !!cliente;
  // Ruli: a seller doesn't set or see credit terms (the database refuses too).
  const verCredito = !RULI || puedeCredito;
  const verBloqueo = RULI ? puedeCredito : isAdmin;
  const verDeuda = RULI && puedeCredito;
  const [historial, setHistorial] = useState(false);
  const [nombre, setNombre] = useState(cliente?.nombre ?? "");
  const [telefono, setTelefono] = useState(cliente?.telefono ?? "");
  const [email, setEmail] = useState(cliente?.email ?? "");
  const [tipo, setTipo] = useState<CustomerTipo>(cliente?.tipo ?? "publico");
  const [descuento, setDescuento] = useState(
    cliente ? String(pct(cliente.descuento_pct)) : "0",
  );
  const [notas, setNotas] = useState(cliente?.notas ?? "");
  const [creditoDias, setCreditoDias] = useState(
    cliente?.credito_dias != null ? String(cliente.credito_dias) : "",
  );
  const [creditoLimite, setCreditoLimite] = useState(
    cliente?.credito_limite_cents != null ? String(cliente.credito_limite_cents / 100) : "",
  );
  const [numero, setNumero] = useState(cliente?.numero != null ? String(cliente.numero) : "");
  const [encargado, setEncargado] = useState(cliente?.encargado ?? "");
  const [direccion, setDireccion] = useState(cliente?.direccion ?? "");
  const [referencias, setReferencias] = useState(cliente?.referencias ?? "");
  const [ubicacion, setUbicacion] = useState(cliente?.ubicacion ?? "");
  const [inventoryId, setInventoryId] = useState(cliente?.inventory_id ?? "");
  const [formaPago, setFormaPago] = useState<FormaPago | "">(cliente?.forma_pago ?? "");
  const [bloqueo, setBloqueo] = useState(cliente?.bloqueo_motivo ?? "");
  // Debt the customer already carries (Ruli). Editing loads the open one.
  const [saldoActual, setSaldoActual] = useState<SaldoInicialActual | null>(null);
  const [deuda, setDeuda] = useState("");
  const [deudaFecha, setDeudaFecha] = useState(hoyMX);
  const [deudaVence, setDeudaVence] = useState<string | null>(null); // null = fecha + plazo
  const [deudaNota, setDeudaNota] = useState("");
  const venceAuto = (() => {
    const d = entero(creditoDias);
    return d != null && !Number.isNaN(d) && deudaFecha ? sumarDias(deudaFecha, d) : "";
  })();
  const vence = deudaVence ?? venceAuto;
  useEffect(() => {
    if (!verDeuda || !cliente) return;
    saldoInicialDe(cliente.id).then((r) => {
      if (!r.ok || !r.data) return;
      setSaldoActual(r.data);
      setDeuda(String(r.data.monto_cents / 100));
      setDeudaFecha(r.data.fecha);
      setDeudaVence(r.data.vence ?? "");
      setDeudaNota(r.data.nota ?? "");
    });
  }, [verDeuda, cliente]);
  // Field → message from the schema; cleared field by field as it is edited.
  const [errores, setErrores] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();
  const err = (k: string) =>
    errores[k] ? <span className="mt-1 block text-xs text-red-600 dark:text-red-400">{errores[k]}</span> : null;
  const inv = (k: string) => ({
    "aria-invalid": errores[k] ? true : undefined,
    onInput: () => errores[k] && setErrores(({ [k]: _, ...resto }) => resto),
  });
  // Pending extra-phone input lives here so Guardar can flush it — typing a
  // number and hitting Guardar without pressing + must not silently drop it.
  const [telExtra, setTelExtra] = useState("");
  const [etiquetaExtra, setEtiquetaExtra] = useState("");
  // Ruli: every phone in one list, the principal first.
  const [tels, setTels] = useState<FilaTel[]>(() => [
    { k: 0, telefono: cliente?.telefono ?? "", etiqueta: "", encargado: true },
    ...(cliente?.customer_phones ?? []).map((p, i) => ({ k: i + 1, telefono: p.telefono, etiqueta: p.etiqueta ?? "", encargado: false })),
  ]);
  useEffect(() => {
    if (!RULI || !cliente) return;
    etiquetaPrincipal(cliente.id).then((e) => {
      if (e) setTels((fs) => fs.map((f) => (f.k === 0 && !f.etiqueta ? { ...f, etiqueta: e } : f)));
    });
    encargadosDe(cliente.id).then((enc) => {
      setTels((fs) => fs.map((f) => ({ ...f, encargado: enc.includes(f.telefono.replace(/\D/g, "").slice(-10)) })));
    }, () => {});
  }, [cliente]);
  const [verMotivo, setVerMotivo] = useState(!!cliente?.bloqueo_motivo);
  // Sections start open when they already hold something.
  const [entregaAbierta] = useState(!!(direccion || referencias || ubicacion || inventoryId));
  const [masAbierta] = useState(!!(email || notas || decimal(descuento)));

  function save() {
    const lista: TelefonoLista[] = tels
      .filter((t, i) => i === 0 || t.telefono.trim())
      .map((t) => ({ telefono: t.telefono.trim(), etiqueta: t.etiqueta.trim() || null, ...(RULI ? { encargado: t.encargado } : {}) }));
    if (RULI) {
      if (!lista.some((t) => t.encargado)) return toast.error("Marca al menos un número como encargado");
      const malo = lista.slice(1).find((t) => t.telefono.replace(/\D/g, "").length < 10);
      if (malo) return toast.error(`El ${malo.telefono} es inválido: corrígelo o quítalo`);
      const diez = lista.map((t) => t.telefono.replace(/\D/g, "").slice(-10));
      if (new Set(diez).size !== diez.length) return toast.error("Hay un teléfono repetido en la lista");
    }
    const payload: CustomerInput = {
      nombre,
      telefono: RULI ? lista[0].telefono : telefono,
      email: email || null,
      descuento_pct: decimal(descuento),
      tipo,
      notas: notas || null,
      credito_dias: entero(creditoDias),
      credito_limite_cents: pesosACentavos(creditoLimite),
      numero: entero(numero),
      encargado,
      direccion,
      referencias,
      ubicacion,
      inventory_id: inventoryId || null,
      forma_pago: formaPago || null,
      bloqueo_motivo: bloqueo,
    };
    const v = customerInputSchema.safeParse(payload);
    if (!v.success) {
      const e = erroresPorCampo(v.error);
      setErrores(e);
      return toast.error(Object.keys(e).length === 1 ? Object.values(e)[0] : "Revisa los campos marcados en rojo");
    }
    setErrores({});

    let saldo: SaldoInicial | null = null;
    if (verDeuda && deuda.trim()) {
      const monto = pesosACentavos(deuda);
      if (!monto || Number.isNaN(monto)) return toast.error("El monto de la deuda es inválido");
      if (!deudaFecha || deudaFecha > hoyMX()) return toast.error("La fecha de la deuda no puede ser futura");
      if (vence && vence < deudaFecha) return toast.error("El vencimiento no puede ser antes de la fecha de la deuda");
      saldo = { monto_cents: monto, fecha: deudaFecha, vence: vence || null, nota: deudaNota.trim() || null };
    }

    // A typed-but-not-added extra phone must be valid or explicitly cleared —
    // silently dropping it is how numbers get lost.
    const extraPendiente = telExtra.trim();
    if (esEdit && extraPendiente && extraPendiente.replace(/\D/g, "").length < 10)
      return toast.error("El teléfono adicional es inválido: agrégalo con + o bórralo");

    start(async () => {
      try {
        if (esEdit) {
          unwrap(await editarCliente(cliente!.id, payload, RULI ? lista : undefined));
          const a = saldoActual;
          const cambio = saldo && (!a || a.monto_cents !== saldo.monto_cents || a.fecha !== saldo.fecha
            || (a.vence ?? null) !== saldo.vence || (a.nota ?? null) !== saldo.nota);
          if (saldo && cambio) unwrap(await guardarSaldoInicial(cliente!.id, a?.id ?? null, saldo));
          if (extraPendiente)
            await agregarTelefono(cliente!.id, extraPendiente, etiquetaExtra || null);
        } else {
          unwrap(await crearCliente(payload, saldo, RULI ? lista : undefined));
        }
        toast.success(esEdit ? "Cliente actualizado" : "Cliente registrado");
        onClose();
        router.refresh();
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Error al guardar");
      }
    });
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={esEdit ? "Editar cliente" : "Nuevo cliente"}
      className={RULI ? "max-w-lg" : "max-w-md"}
    >
      <div className="space-y-4">
        <div className="flex items-start gap-2">
          <label className="block min-w-0 flex-1">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">Nombre o taller</span>
            <Input
              {...inv("nombre")} value={nombre}
              onChange={(e) => setNombre(e.target.value)}
              placeholder="Taller Los Chavales"
              autoFocus
            />
            {err("nombre")}
          </label>
          {RULI && (
            <label className="block w-24">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">No.</span>
              <Input {...inv("numero")} value={numero} onChange={(e) => setNumero(e.target.value)} inputMode="numeric" placeholder="Auto" />
              {err("numero")}
            </label>
          )}
        </div>
        {RULI ? (
          <ListaTelefonos
            filas={tels}
            setFilas={setTels}
            clienteId={cliente?.id ?? null}
            error={err("telefono")}
            onEdit={() => errores.telefono && setErrores(({ telefono: _, ...resto }) => resto)}
          />
        ) : (
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">
              Teléfono / WhatsApp <span className="text-red-500">*</span>
            </span>
            <Input {...inv("telefono")} value={telefono} onChange={(e) => setTelefono(e.target.value)} inputMode="tel" placeholder="55 1234 5678" />
            {err("telefono")}
          </label>
        )}
        <div>
          <span className="mb-1 block text-xs font-medium text-muted-foreground">Tipo</span>
          <Segmentado label="Tipo de cliente" opciones={TIPOS} value={tipo} onChange={(v) => setTipo(v as CustomerTipo)} />
        </div>
        {RULI && (
          <Seccion titulo="Entrega y ruta" resumen="Dirección, referencias, ubicación de Maps, ruta" abierta={entregaAbierta}
            errores={errores} campos={["direccion", "referencias", "ubicacion", "inventory_id"]}>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">Dirección de entrega</span>
              <Input {...inv("direccion")} value={direccion} onChange={(e) => setDireccion(e.target.value)} placeholder="Calle y número, colonia, ciudad" />
              {err("direccion")}
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-muted-foreground">Referencias</span>
                <Input {...inv("referencias")} value={referencias} onChange={(e) => setReferencias(e.target.value)} placeholder="Portón verde, junto a…" />
                {err("referencias")}
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-muted-foreground">Ruta / almacén</span>
                <Select {...inv("inventory_id")} value={inventoryId} onChange={(e) => setInventoryId(e.target.value)}>
                  <option value="">Sin asignar</option>
                  {inventarios.map((i) => (
                    <option key={i.id} value={i.id}>{i.name}</option>
                  ))}
                </Select>
                {err("inventory_id")}
              </label>
            </div>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">Ubicación (enlace de Maps)</span>
              <Input {...inv("ubicacion")} value={ubicacion} onChange={(e) => setUbicacion(e.target.value)} placeholder="Pega el enlace que te mandó por WhatsApp" />
              {err("ubicacion")}
            </label>
          </Seccion>
        )}
        <Seccion titulo="Más datos" resumen="Correo, descuento, notas" abierta={masAbierta}
          errores={errores} campos={["email", "descuento_pct", "notas"]}>
          <div className="grid grid-cols-[1fr_6rem] gap-2">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">Correo</span>
              <Input {...inv("email")} value={email} onChange={(e) => setEmail(e.target.value)} inputMode="email" placeholder="cliente@correo.com" />
              {err("email")}
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">Descuento %</span>
              <Input {...inv("descuento_pct")} value={descuento} onChange={(e) => setDescuento(e.target.value)} inputMode="decimal" placeholder="0" />
              {err("descuento_pct")}
            </label>
          </div>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">Notas</span>
            <Input {...inv("notas")} value={notas} onChange={(e) => setNotas(e.target.value)} placeholder="Referencia, preferencias, historial…" />
            {err("notas")}
          </label>
        </Seccion>
        {verCredito ? (
          <fieldset className="space-y-3 rounded-xl border border-border p-3">
            <legend className="px-1 text-xs font-medium text-muted-foreground">Crédito</legend>
            {RULI && (
              <>
                <div>
                  <span className="mb-1 block text-xs font-medium text-muted-foreground">Cómo paga</span>
                  <Segmentado label="Cómo paga" opciones={FORMAS} value={formaPago}
                    onChange={(v) => setFormaPago(formaPago === v ? "" : (v as FormaPago))} />
                  {err("forma_pago")}
                </div>
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-muted-foreground">Quién paga (si no es quien pide)</span>
                  <Input {...inv("encargado")} value={encargado} onChange={(e) => setEncargado(e.target.value)} placeholder="Dueño del taller" />
                  {err("encargado")}
                </label>
              </>
            )}
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-muted-foreground">Límite $</span>
                <Input {...inv("credito_limite_cents")} value={creditoLimite} onChange={(e) => setCreditoLimite(e.target.value)} inputMode="decimal" placeholder="Sin límite" />
                {err("credito_limite_cents")}
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-muted-foreground">Días para pagar</span>
                <Input {...inv("credito_dias")} value={creditoDias} onChange={(e) => setCreditoDias(e.target.value)} inputMode="numeric" placeholder={MARCA.id === "ruli" ? "1 día" : "Sin plazo"} />
                {err("credito_dias")}
              </label>
            </div>
            {verDeuda && (
              <div className="space-y-2">
                <span className="block text-xs font-medium text-muted-foreground">¿Ya debe algo?</span>
                {saldoActual && saldoActual.pagado_cents > 0 && (
                  <p className="text-xs text-muted-foreground">Ya abonó {formatMXN(saldoActual.pagado_cents)}: el monto no puede quedar abajo de eso.</p>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <Input aria-label="Monto que debe" value={deuda} onChange={(e) => setDeuda(e.target.value)} inputMode="decimal" placeholder="$ Sin deuda" />
                  <Input aria-label="Fecha de la deuda" type="date" value={deudaFecha} max={hoyMX()} onChange={(e) => setDeudaFecha(e.target.value)} />
                </div>
                {deuda.trim() && (
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block">
                      <span className="mb-1 block text-xs font-medium text-muted-foreground">Vence</span>
                      <Input type="date" value={vence} min={deudaFecha} onChange={(e) => setDeudaVence(e.target.value)} />
                    </label>
                    <label className="block">
                      <span className="mb-1 block text-xs font-medium text-muted-foreground">Nota</span>
                      <Input value={deudaNota} onChange={(e) => setDeudaNota(e.target.value)} placeholder="Saldo de libreta" />
                    </label>
                  </div>
                )}
              </div>
            )}
            {verBloqueo && (verMotivo ? (
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-muted-foreground">Bloquear crédito (motivo)</span>
                <Input {...inv("bloqueo_motivo")} value={bloqueo} onChange={(e) => setBloqueo(e.target.value)}
                  placeholder="Vacío = sin bloqueo manual" autoFocus={!cliente?.bloqueo_motivo} />
                {err("bloqueo_motivo")}
              </label>
            ) : (
              <button type="button" onClick={() => setVerMotivo(true)}
                className="cursor-pointer text-xs font-medium text-red-700 hover:underline dark:text-red-400">
                Bloquear crédito…
              </button>
            ))}
          </fieldset>
        ) : (
          <p className="text-xs text-muted-foreground">El crédito (límite, días, deuda de inicio) lo pone un dueño o encargado.</p>
        )}
        {!RULI && esEdit && (
          <TelefonosExtra
            cliente={cliente!}
            tel={telExtra}
            setTel={setTelExtra}
            etiqueta={etiquetaExtra}
            setEtiqueta={setEtiquetaExtra}
          />
        )}
        <div className="flex justify-end gap-2 border-t border-border pt-3">
          {esEdit && verDeuda && (
            <Button variant="ghost" className="mr-auto" onClick={() => setHistorial(true)} disabled={pending}>
              Historial de crédito
            </Button>
          )}
          <Button variant="ghost" onClick={onClose} disabled={pending}>
            Cancelar
          </Button>
          <Button onClick={save} loading={pending}>
            {esEdit ? "Guardar" : "Registrar"}
          </Button>
        </div>
      </div>
      {historial && cliente && (
        <HistorialCreditoModal customerId={cliente.id} nombre={cliente.nombre} onClose={() => setHistorial(false)} />
      )}
    </Modal>
  );
}

type OtroCliente = { numero: number | null; nombre: string; es_principal: boolean };
type FilaTel = { k: number; telefono: string; etiqueta: string; encargado: boolean; otros?: OtroCliente[] };

/** Pick-one buttons. Fewer taps than a <select> for 2–4 choices. */
function Segmentado({ label, opciones, value, onChange }: {
  label: string;
  opciones: [string, string][];
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="grid auto-cols-fr grid-flow-col gap-1 rounded-xl bg-muted p-1">
      {opciones.map(([v, l]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)}
          className={cn(
            "min-h-10 cursor-pointer rounded-lg px-2 text-sm font-medium transition-colors",
            value === v ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
          )}>
          {l}
        </button>
      ))}
    </div>
  );
}

/** Folded part of the form; opens itself when one of its fields has an error. */
function Seccion({ titulo, resumen, abierta, errores, campos, children }: {
  titulo: string;
  resumen: string;
  abierta: boolean;
  errores: Record<string, string>;
  campos: string[];
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (ref.current && campos.some((c) => errores[c])) ref.current.open = true;
  }, [errores]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <details ref={ref} open={abierta} className="group rounded-xl border border-border">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 p-3 [&::-webkit-details-marker]:hidden">
        <span>
          <span className="block text-sm font-medium">{titulo}</span>
          <span className="block text-xs text-muted-foreground">{resumen}</span>
        </span>
        <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
      </summary>
      <div className="space-y-2 border-t border-border p-3">{children}</div>
    </details>
  );
}

/**
 * Ruli: the owner and each mechanic who writes on WhatsApp, as one list. The
 * first is the principal. A number may also belong to other workshops (a
 * freelance mechanic): it's shown, and saved in both.
 */
function ListaTelefonos({ filas, setFilas, clienteId, error, onEdit }: {
  filas: FilaTel[];
  setFilas: React.Dispatch<React.SetStateAction<FilaTel[]>>;
  clienteId: string | null;
  error: React.ReactNode;
  onEdit: () => void;
}) {
  const sig = useRef(1000);
  const cambiar = (k: number, patch: Partial<FilaTel>) =>
    setFilas((fs) => fs.map((f) => (f.k === k ? { ...f, ...patch } : f)));
  function revisar(f: FilaTel) {
    otrosConTelefono(f.telefono, clienteId).then((otros) => cambiar(f.k, { otros }), () => {});
  }
  const nombre = (o: OtroCliente) => `${o.numero != null ? `#${o.numero} ` : ""}${o.nombre}`;

  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">
          Teléfonos de WhatsApp <span className="text-red-500">*</span>
        </span>
        <span className="text-xs text-muted-foreground">{filas.length === 1 ? "1 número" : `${filas.length} números`}</span>
      </div>
      <p className="text-xs text-muted-foreground">
Dueño y cada mecánico que te escribe. Sus chats y pedidos quedan juntos bajo este cliente. Los
        encargados ven la deuda y el estado de cuenta en la tienda; los demás solo pueden pedir.
      </p>
      {filas.map((f, i) => {
        const principalDeOtro = i === 0 && f.otros?.some((o) => o.es_principal);
        return (
          <div key={f.k} className="space-y-1">
            <div className="flex gap-2">
              <Input
                value={f.telefono}
                onChange={(e) => { cambiar(f.k, { telefono: e.target.value, otros: undefined }); onEdit(); }}
                onBlur={() => revisar(f)}
                inputMode="tel"
                placeholder="477 123 4567"
                aria-label={i === 0 ? "Teléfono principal" : `Teléfono ${i + 1}`}
                aria-invalid={(i === 0 && !!error) || principalDeOtro || undefined}
                className="min-w-0 flex-1"
              />
              <Input
                value={f.etiqueta}
                onChange={(e) => cambiar(f.k, { etiqueta: e.target.value })}
                placeholder={i === 0 ? "Quién es (dueño)" : "Quién es"}
                aria-label="Quién es"
                className="w-36"
              />
              {filas.length > 1 && (
                <button type="button" onClick={() => setFilas((fs) => fs.filter((x) => x.k !== f.k))}
                  aria-label={`Quitar ${f.telefono || "número"}`}
                  className="cursor-pointer rounded-sm p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-red-600 dark:hover:text-red-400">
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              {i === 0 ? (
                <p className="text-xs text-muted-foreground">Principal: aquí le llegan cotizaciones y avisos</p>
              ) : (
                <button type="button" onClick={() => setFilas((fs) => [f, ...fs.filter((x) => x.k !== f.k)])}
                  className="cursor-pointer text-xs font-medium text-primary hover:underline">
                  Hacer principal
                </button>
              )}
              <label className="flex min-h-8 cursor-pointer items-center gap-1.5 text-xs font-medium">
                <input type="checkbox" checked={f.encargado} onChange={(e) => cambiar(f.k, { encargado: e.target.checked })} className="h-4 w-4 accent-foreground" />
                Encargado
              </label>
            </div>
            {i === 0 && error}
            {principalDeOtro ? (
              <p className="rounded-lg bg-red-50 px-2 py-1 text-xs text-red-800 dark:bg-red-950 dark:text-red-200">
                Ya es el principal de {f.otros!.filter((o) => o.es_principal).map(nombre).join(", ")}: agrega otro como principal y deja este como extra.
              </p>
            ) : f.otros?.length ? (
              <p className="rounded-lg bg-amber-50 px-2 py-1 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-200">
                También trabaja con {f.otros.map(nombre).join(", ")}. Queda en los dos.
              </p>
            ) : null}
          </div>
        );
      })}
      <button type="button" onClick={() => setFilas((fs) => [...fs, { k: sig.current++, telefono: "", etiqueta: "", encargado: false }])}
        className="flex cursor-pointer items-center gap-1 text-sm font-medium text-primary hover:underline">
        <Plus className="h-4 w-4" /> Agregar otro número
      </button>
    </div>
  );
}

// Additional phones, managed inline while editing. Saves on the spot (each
// add/remove is its own server action). The add-input state is owned by the
// parent modal so Guardar can flush a typed-but-not-added number.
function TelefonosExtra({
  cliente,
  tel,
  setTel,
  etiqueta,
  setEtiqueta,
}: {
  cliente: Customer;
  tel: string;
  setTel: (v: string) => void;
  etiqueta: string;
  setEtiqueta: (v: string) => void;
}) {
  const router = useRouter();
  const [phones, setPhones] = useState<CustomerPhone[]>(cliente.customer_phones ?? []);
  const [pending, start] = useTransition();

  function add() {
    if (tel.replace(/\D/g, "").length < 10)
      return toast.error("Teléfono inválido (al menos 10 dígitos)");
    start(async () => {
      try {
        const row = await agregarTelefono(cliente.id, tel, etiqueta || null);
        setPhones((p) => [...p, row]);
        setTel("");
        setEtiqueta("");
        router.refresh();
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Error al agregar");
      }
    });
  }

  function remove(id: string) {
    start(async () => {
      try {
        await quitarTelefono(id);
        setPhones((p) => p.filter((x) => x.id !== id));
        router.refresh();
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Error al quitar");
      }
    });
  }

  return (
    <div className="space-y-2 rounded-lg border border-border p-3">
      <span className="block text-xs font-medium text-muted-foreground">
        Teléfonos adicionales
      </span>
      {phones.map((p) => (
        <div key={p.id} className="flex items-center gap-2 text-sm">
          <Phone className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">
            {p.telefono}
            {p.etiqueta && (
              <span className="text-muted-foreground"> ({p.etiqueta})</span>
            )}
          </span>
          <button
            onClick={() => remove(p.id)}
            disabled={pending}
            aria-label={`Quitar ${p.telefono}`}
            className="cursor-pointer rounded-sm p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-red-600 dark:hover:text-red-400"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
      <div className="flex gap-2">
        <Input
          value={tel}
          onChange={(e) => setTel(e.target.value)}
          inputMode="tel"
          placeholder="55 1234 5678"
          className="flex-1"
        />
        <Input
          value={etiqueta}
          onChange={(e) => setEtiqueta(e.target.value)}
          placeholder="Etiqueta"
          className="w-28"
        />
        <Button variant="ghost" onClick={add} loading={pending}>
          <Plus className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}

/**
 * "Combinar": the same person registered twice — "jairo" and "joven jairo"
 * with the same phone written two ways — becomes one record.
 *
 * The seller picks the twin and which name stays; everything else (purchases,
 * debt, store credit, quotes, warranties, the other phone numbers) moves onto
 * it. Nothing is deleted: the absorbed record is archived.
 */
function FusionModal({
  base,
  candidatos,
  onClose,
}: {
  base: Customer;
  candidatos: Customer[];
  onClose: () => void;
}) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [otro, setOtro] = useState<Customer | null>(null);
  // Which record survives. Defaults to the one the merge started from.
  const [conservar, setConservar] = useState<"base" | "otro">("base");
  const [pending, start] = useTransition();

  const sugeridos = useMemo(() => {
    const digits = (s: string | null) => (s ?? "").replace(/\D/g, "").slice(-10);
    const tel = digits(base.telefono);
    const nombre = base.nombre.trim().toLowerCase();
    const texto = q.trim().toLowerCase();
    const puntua = (c: Customer) => {
      const tels = [c.telefono, ...(c.customer_phones ?? []).map((p) => p.telefono)].map(digits);
      if (tel && tels.includes(tel)) return 0; // same phone: almost surely the same person
      if (c.nombre.toLowerCase().includes(nombre) || nombre.includes(c.nombre.toLowerCase())) return 1;
      return 2;
    };
    return candidatos
      .filter((c) =>
        texto
          ? `${c.nombre} ${c.telefono ?? ""} ${(c.customer_phones ?? []).map((p) => p.telefono).join(" ")}`
              .toLowerCase()
              .includes(texto)
          : puntua(c) < 2,
      )
      .sort((a, b) => puntua(a) - puntua(b) || a.nombre.localeCompare(b.nombre, "es"))
      .slice(0, 8);
  }, [candidatos, q, base]);

  const queda = conservar === "base" ? base : otro;
  const seVa = conservar === "base" ? otro : base;

  function combinar() {
    if (!otro || !queda || !seVa) return;
    start(async () => {
      const r = await fusionarClientes(queda.id, seVa.id);
      if (!r.ok) {
        toast.error(r.error);
        return;
      }
      const piezas = [
        r.data.ventas && `${r.data.ventas} ${r.data.ventas === 1 ? "venta" : "ventas"}`,
        r.data.cotizaciones && `${r.data.cotizaciones} cotiz.`,
        r.data.saldo_movs && `${r.data.saldo_movs} mov. de saldo`,
        r.data.garantias && `${r.data.garantias} garantías`,
        r.data.telefonos && `${r.data.telefonos} tel.`,
      ].filter(Boolean);
      toast.success(
        `Combinados en ${queda.nombre}${piezas.length ? ` · se movieron ${piezas.join(", ")}` : ""}`,
      );
      onClose();
      router.refresh();
    });
  }

  return (
    <Modal open onClose={onClose} title="Combinar clientes" className="max-w-lg">
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Une dos registros de la misma persona. Las compras, la deuda, el saldo
          y los teléfonos quedan en uno solo.
        </p>

        <div className="rounded-xl border border-border p-3">
          <p className="text-xs text-muted-foreground">Vas a combinar</p>
          <p className="text-sm font-medium">{base.nombre}</p>
          {base.telefono && <p className="text-xs text-muted-foreground">{base.telefono}</p>}
        </div>

        {!otro ? (
          <div className="space-y-2">
            <p className="text-sm font-medium">¿Con cuál?</p>
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Busca por nombre o teléfono…" />
            {sugeridos.length === 0 ? (
              <p className="py-3 text-center text-sm text-muted-foreground">
                {q ? "Sin resultados." : "Escribe para buscar al otro registro."}
              </p>
            ) : (
              <ul className="divide-y divide-border rounded-xl border border-border">
                {sugeridos.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => setOtro(c)}
                      className="flex w-full cursor-pointer items-center justify-between gap-3 px-3 py-2.5 text-left hover:bg-muted/50"
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium">{c.nombre}</span>
                        <span className="block truncate text-xs text-muted-foreground">{c.telefono}</span>
                      </span>
                      <Merge className="h-4 w-4 shrink-0 text-muted-foreground" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <>
            <fieldset className="space-y-2">
              <legend className="mb-1 text-sm font-medium">¿Cuál registro se queda?</legend>
              {(
                [
                  ["base", base],
                  ["otro", otro],
                ] as const
              ).map(([k, c]) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={conservar === k}
                  onClick={() => setConservar(k)}
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-3 rounded-xl border p-3 text-left",
                    conservar === k ? "border-primary bg-muted/40" : "border-border hover:bg-muted/30",
                  )}
                >
                  <span
                    className={cn(
                      "h-4 w-4 shrink-0 rounded-full border-2",
                      conservar === k ? "border-primary bg-primary" : "border-border",
                    )}
                  />
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{c.nombre}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {c.telefono}
                      {pct(c.descuento_pct) > 0 && ` · ${pct(c.descuento_pct)}% desc.`}
                    </span>
                  </span>
                </button>
              ))}
            </fieldset>

            <p className="rounded-xl bg-muted/50 p-3 text-xs leading-relaxed text-muted-foreground">
              Todo lo de <b className="text-foreground">{seVa?.nombre}</b> pasa a{" "}
              <b className="text-foreground">{queda?.nombre}</b>: compras, notas de crédito, saldo a
              favor, cotizaciones, garantías y sus teléfonos. El registro de {seVa?.nombre} se
              archiva; nada se borra. Se queda el descuento más alto de los dos.
            </p>

            <div className="flex gap-2">
              <Button variant="secondary" className="flex-1" onClick={() => setOtro(null)} disabled={pending}>
                Elegir otro
              </Button>
              <Button className="flex-2" onClick={combinar} loading={pending}>
                <Merge className="h-4 w-4" />
                Combinar en {queda?.nombre}
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
