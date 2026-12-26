"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ArrowLeft, Bot, Send, User, Hand, ImageIcon, MessageSquare, Loader2, Lightbulb, Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EmptyState } from "@/components/ui/empty-state";
import { unwrap } from "@/lib/errors";
import {
  listarConversaciones,
  verHilo,
  tomarConversacion,
  ponerCobranza,
  responder,
  type ConversacionBandeja,
  type MensajeBandeja,
} from "./bandeja-actions";
import { EnsenarDrawer } from "./EnsenarDrawer";
import { seccionDe, type Seccion } from "./secciones";

// How often the open thread and the list re-read. Polling rather than a
// realtime subscription: a shop has a handful of live conversations, and this
// needs no new infrastructure to keep working.
const REFRESCO_MS = 5000;

// Fixed zone: the server renders the list too, and it runs in UTC.
const TZ = "America/Mexico_City";
const hora = (iso: string) =>
  new Date(iso).toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit", timeZone: TZ });
const diaDe = (d: Date | string) => new Date(d).toLocaleDateString("en-CA", { timeZone: TZ });
const fecha = (iso: string) =>
  diaDe(iso) === diaDe(new Date())
    ? hora(iso)
    : new Date(iso).toLocaleDateString("es-MX", { day: "2-digit", month: "short", timeZone: TZ });
/** The divider between days: "Hoy", "Ayer", "lunes, 21 de diciembre de 2026". */
const tituloDia = (iso: string) => {
  const dia = diaDe(iso);
  if (dia === diaDe(new Date())) return "Hoy";
  if (dia === diaDe(new Date(Date.now() - 86_400_000))) return "Ayer";
  return new Date(iso).toLocaleDateString("es-MX", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: TZ });
};

/** Loaded history plus a fresh page: each message once, oldest first. */
const juntar = (a: MensajeBandeja[], b: MensajeBandeja[]) =>
  [...new Map([...a, ...b].map((m) => [m.id, m])).values()].sort((x, y) =>
    x.created_at < y.created_at ? -1 : x.created_at > y.created_at ? 1 : 0,
  );

// Accents and case don't count when looking someone up.
const plano = (t: string) => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
/** What the customer read: without the agent's own ⟦notes⟧. */
const sinNotas = (t: string) => t.replace(/\s*⟦[^⟧]*⟧/g, "");

/** One customer's numbers together (a workshop's mechanics); unknown numbers alone. */
type Grupo = {
  key: string;
  nombre: string;
  /** Newest first, like the list they come from. */
  convs: ConversacionBandeja[];
};

const nombreDe = (c: ConversacionBandeja) =>
  c.cliente_nombre ?? c.proveedor ?? c.telefono ?? (c.username ? `@${c.username}` : c.clave);
const quienDe = (c: ConversacionBandeja) => c.quien ?? `…${(c.telefono ?? c.clave).slice(-4)}`;

function agrupar(convs: ConversacionBandeja[]): Grupo[] {
  const m = new Map<string, Grupo>();
  for (const c of convs) {
    const key = c.cliente_id ?? c.clave;
    const g = m.get(key);
    if (g) g.convs.push(c);
    else m.set(key, { key, nombre: nombreDe(c), convs: [c] });
  }
  return [...m.values()];
}

const SECCIONES: [Seccion, string][] = [
  ["compras", "Compras"],
  ["cobranza", "Cobranza"],
  ["ventas", "Ventas"],
  ["ia", "IA"],
];
/** Whose sale it is; a paused chat nobody took yet has no one. */
const POR_TOMAR = "por_tomar";
const duenoDe = (c: ConversacionBandeja) => c.asesor_id ?? POR_TOMAR;

export function BandejaView({
  yo,
  inicial,
  abrir = null,
  puedeEnsenar = false,
}: {
  /** The signed-in user's id. */
  yo: string;
  /** A conversation to open on arrival (?chat=), from a notification. */
  abrir?: string | null;
  inicial: ConversacionBandeja[];
  /** Admins can teach the agent from any of its replies. */
  puedeEnsenar?: boolean;
}) {
  const [convs, setConvs] = useState(inicial);
  const grupos = useMemo(() => agrupar(convs), [convs]);
  const pedido = abrir ? grupos.find((g) => g.convs.some((c) => c.clave === abrir)) : undefined;
  const [sel, setSel] = useState<string | null>((pedido ?? grupos[0])?.key ?? null);
  // Phones show one pane at a time: the list, or the open thread.
  const [enHilo, setEnHilo] = useState(!!pedido);
  const grupo = grupos.find((g) => g.key === sel) ?? null;
  // Which of the group's numbers the reply goes to; default its newest.
  const [destino, setDestino] = useState<string | null>(null);
  // Only one number's messages, or all of them.
  const [filtro, setFiltro] = useState<string | null>(null);
  const [hilo, setHilo] = useState<MensajeBandeja[]>([]);
  // null until the first page lands: then, whether older messages remain.
  const [hayMas, setHayMas] = useState<boolean | null>(null);
  const [cargandoMas, setCargandoMas] = useState(false);
  const [busca, setBusca] = useState("");
  const [seccion, setSeccion] = useState<Seccion | null>(null);
  // Within Ventas: one person's chats, or everyone's.
  const [persona, setPersona] = useState<string | null>(null);
  const [texto, setTexto] = useState("");
  const [enviando, setEnviando] = useState(false);
  // The agent reply being taught from, if the panel is open.
  const [ensenar, setEnsenar] = useState<MensajeBandeja | null>(null);
  const cajaRef = useRef<HTMLDivElement>(null);
  // At the bottom of the thread: only then do new messages scroll it.
  const alFinal = useRef(true);
  // The thread's height before older messages go on top, to stay in place.
  const altoPrevio = useRef<number | null>(null);
  // The chat on screen, for answers that arrive after switching to another.
  const abierto = useRef(sel);

  const actual = grupo?.convs.find((c) => c.clave === destino) ?? grupo?.convs[0] ?? null;
  // Sorted: the list reorders with every message, the thread is the same one.
  const claves = grupo?.convs.map((c) => c.clave).sort().join(",") ?? "";
  const varios = (grupo?.convs.length ?? 0) > 1;
  const quienPorClave = new Map(grupo?.convs.map((c) => [c.clave, quienDe(c)]) ?? []);
  const visibles = useMemo(() => (filtro ? hilo.filter((m) => m.numero === filtro) : hilo), [hilo, filtro]);

  const cuenta = (s: Seccion) => grupos.filter((g) => g.convs.some((c) => seccionDe(c) === s)).length;
  const nombreDueno = (c: ConversacionBandeja) =>
    c.asesor_id ? (c.asesor ?? "Asesor") : "Por tomar";
  const enVentas = convs.filter((c) => seccionDe(c) === "ventas");
  // Everyone with a sale now: unclaimed first, then me, then the rest.
  const lugar = (id: string) => (id === POR_TOMAR ? 0 : id === yo ? 1 : 2);
  const personas = [...new Map(enVentas.map((c) => [duenoDe(c), nombreDueno(c)]))].sort(
    (a, b) => lugar(a[0]) - lugar(b[0]) || a[1].localeCompare(b[1], "es"),
  );
  // Someone whose last chat moved on has no chip any more: back to everyone.
  const dueno = seccion === "ventas" && personas.some(([id]) => id === persona) ? persona : null;
  const enLista = (c: ConversacionBandeja) =>
    (!seccion || seccionDe(c) === seccion) && (!dueno || duenoDe(c) === dueno);
  const buscado = plano(busca.trim());
  const listados = grupos.filter(
    (g) =>
      g.convs.some(enLista) &&
      (!buscado ||
        plano([g.nombre, ...g.convs.flatMap((c) => [c.telefono, c.username, c.quien])].join(" ")).includes(buscado)),
  );

  function elegir(key: string, clave: string | null) {
    setEnHilo(true);
    if (key === sel) return;
    abierto.current = key;
    alFinal.current = true;
    setSel(key);
    setDestino(clave);
    setFiltro(null);
    setHilo([]);
    setHayMas(null);
    setTexto(""); // a draft for one customer must not go to the next
  }

  const refrescar = useCallback(async () => {
    const chat = abierto.current;
    try {
      const [lista, pagina] = await Promise.all([listarConversaciones(), verHilo(claves ? claves.split(",") : [])]);
      setConvs(lista);
      if (!claves || abierto.current !== chat) return;
      setHilo((h) => juntar(h, pagina.mensajes));
      // Later refreshes only see the newest page; what is older was settled.
      setHayMas((h) => h ?? pagina.hayMas);
    } catch {
      /* a failed poll is not worth a toast; the next one will land */
    }
  }, [claves]);

  useEffect(() => {
    refrescar();
    const t = setInterval(() => {
      if (!document.hidden) refrescar();
    }, REFRESCO_MS);
    return () => clearInterval(t);
  }, [refrescar]);

  async function verAnteriores() {
    if (!hilo.length || cargandoMas) return;
    const chat = abierto.current;
    setCargandoMas(true);
    try {
      const pagina = await verHilo(claves.split(","), hilo[0].created_at);
      if (abierto.current !== chat) return;
      altoPrevio.current = cajaRef.current?.scrollHeight ?? null;
      setHilo((h) => juntar(h, pagina.mensajes));
      setHayMas(pagina.hayMas);
    } catch {
      toast.error("No se pudieron traer los mensajes anteriores");
    } finally {
      setCargandoMas(false);
    }
  }

  // Follow the conversation as it grows, unless they scrolled up to read.
  useLayoutEffect(() => {
    const caja = cajaRef.current;
    if (!caja) return;
    if (altoPrevio.current !== null) {
      caja.scrollTop += caja.scrollHeight - altoPrevio.current;
      altoPrevio.current = null;
    } else if (alFinal.current) caja.scrollTop = caja.scrollHeight;
  }, [visibles, enHilo]);

  /** Taking a chat moves it to another section: go with it, or it seems to vanish. */
  function seguir(chat: string | null, cambio: Partial<ConversacionBandeja>) {
    if (!actual || !seccion || abierto.current !== chat) return;
    const c = { ...actual, ...cambio };
    setSeccion(seccionDe(c));
    if (persona !== duenoDe(c)) setPersona(null);
  }

  async function controlar(tomar: boolean) {
    if (!actual) return;
    const chat = abierto.current;
    try {
      unwrap(await tomarConversacion(actual.clave, tomar));
      toast.success(tomar ? "Tomaste la conversación" : "Devuelta al bot");
      await refrescar();
      seguir(chat, { estado: tomar ? "asesor" : "bot", asesor_id: tomar ? yo : null });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Error");
    }
  }

  async function moverCobranza() {
    if (!actual) return;
    const chat = abierto.current;
    try {
      unwrap(await ponerCobranza(actual.clave, !actual.cobranza));
      toast.success(actual.cobranza ? "Ya no está en Cobranza" : "Ahora está en Cobranza");
      await refrescar();
      seguir(chat, { cobranza: !actual.cobranza });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Error");
    }
  }

  async function enviar() {
    if (!actual || !texto.trim()) return;
    setEnviando(true);
    const cuerpo = texto.trim();
    const chat = abierto.current;
    setTexto("");
    alFinal.current = true;
    try {
      unwrap(await responder(actual.clave, cuerpo));
      await refrescar();
      seguir(chat, { estado: "asesor", asesor_id: yo });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "No se pudo enviar");
      if (abierto.current === chat) setTexto(cuerpo); // don't lose what they wrote
    } finally {
      setEnviando(false);
    }
  }

  if (convs.length === 0) {
    return (
      <EmptyState
        icon={MessageSquare}
        title="Sin conversaciones"
        description="Aquí aparecen los chats de WhatsApp en cuanto alguien escriba."
      />
    );
  }

  return (
    <div
      data-alto="completo"
      className="flex min-h-0 flex-1 overflow-hidden rounded-2xl border border-border bg-background shadow-card"
    >
      {/* Lista */}
      <div className={cn("w-full flex-col border-border lg:flex lg:w-80 lg:shrink-0 lg:border-r", enHilo ? "hidden" : "flex")}>
        <div className="space-y-3 border-b border-border p-4">
          <h1 className="text-xl font-semibold tracking-tight">WhatsApp</h1>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
              aria-label="Buscar un chat"
              placeholder="Nombre o teléfono"
              className="pl-9"
            />
          </div>
          <div role="group" aria-label="Sección" className="flex flex-wrap gap-1.5">
            <Chip activo={!seccion} onClick={() => setSeccion(null)}>
              Todos {grupos.length}
            </Chip>
            {SECCIONES.map(([s, nombre]) => (
              <Chip key={s} activo={seccion === s} onClick={() => setSeccion(s)}>
                {nombre} {cuenta(s)}
              </Chip>
            ))}
          </div>
          {seccion === "ventas" && personas.length > 0 && (
            <div role="group" aria-label="Quién la lleva" className="flex flex-wrap gap-1.5 border-t border-border pt-3">
              <Chip activo={!dueno} onClick={() => setPersona(null)}>
                Todas
              </Chip>
              {personas.map(([id, nombre]) => (
                <Chip key={id} activo={dueno === id} onClick={() => setPersona(id)}>
                  {nombre} {grupos.filter((g) => g.convs.some((c) => seccionDe(c) === "ventas" && duenoDe(c) === id)).length}
                </Chip>
              ))}
            </div>
          )}
        </div>
        <ul className="min-h-0 flex-1 divide-y divide-border overflow-y-auto">
          {listados.length === 0 && (
            <li className="px-4 py-8 text-center text-sm text-muted-foreground">
              {buscado ? "Ningún chat con ese nombre o teléfono" : "No hay chats en esta sección"}
            </li>
          )}
          {listados.map((g) => {
            const c = g.convs[0];
            // A workshop writes from several numbers: tag the one that put it in this list.
            const con = g.convs.find((x) => (seccion ? enLista(x) : seccionDe(x) !== "ia")) ?? c;
            const s = seccionDe(con);
            return (
              <li key={g.key}>
                <button
                  onClick={() => elegir(g.key, seccion ? con.clave : null)}
                  aria-current={sel === g.key ? "true" : undefined}
                  className={cn(
                    "relative w-full cursor-pointer px-4 py-3 text-left transition-colors duration-150 hover:bg-muted/60",
                    // A left rail marks the selection: a background alone reads as
                    // hover, and on a long list you lose your place.
                    sel === g.key &&
                      "lg:bg-muted lg:before:absolute lg:before:inset-y-0 lg:before:left-0 lg:before:w-[3px] lg:before:bg-accent",
                  )}
                >
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">{g.nombre}</span>
                    <Badge
                      tone={s === "ventas" && !con.asesor_id ? "warning" : s === "ia" ? "accent" : "neutral"}
                      className="max-w-32 shrink-0"
                    >
                      <span className="truncate">
                        {s === "ventas" ? nombreDueno(con) : SECCIONES.find(([k]) => k === s)![1]}
                      </span>
                    </Badge>
                    <span className="shrink-0 text-xs text-muted-foreground">{fecha(c.ultimo_at)}</span>
                  </div>
                  <p className="mt-1 flex items-center gap-1 text-[13px] text-muted-foreground">
                    {c.ultimo_rol === "assistant" && <Bot aria-label="Agente" className="h-3.5 w-3.5 shrink-0 text-accent" />}
                    {c.ultimo_rol === "asesor" && <Hand aria-label="Asesor" className="h-3.5 w-3.5 shrink-0" />}
                    <span className="truncate">
                      {g.convs.length > 1 && c.ultimo_rol === "user" && `${quienDe(c)}: `}
                      {sinNotas(c.ultimo_texto).replace(/^\[foto\]/, "Foto:")}
                    </span>
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {g.convs.reduce((n, x) => n + x.mensajes, 0).toLocaleString("es-MX")} mensajes
                    {g.convs.length > 1 && ` · ${g.convs.length} números`}
                    {s !== "ventas" && con.estado === "asesor" && con.asesor_id && ` · La lleva ${con.asesor}`}
                  </p>
                </button>
              </li>
            );
          })}
        </ul>
      </div>

      {/* Hilo */}
      <div className={cn("min-w-0 flex-1 flex-col lg:flex", enHilo ? "flex" : "hidden")}>
        {grupo && actual && (
          <>
            <div className="flex items-center gap-2 border-b border-border px-3 py-3 lg:px-4">
              <button
                type="button"
                onClick={() => setEnHilo(false)}
                aria-label="Volver a los chats"
                className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground lg:hidden"
              >
                <ArrowLeft className="h-5 w-5" />
              </button>
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-base font-semibold">
                  {grupo.nombre}
                  {varios && <span className="font-normal text-muted-foreground"> · {quienDe(actual)}</span>}
                </h2>
                <p className="mt-0.5 flex items-center gap-1.5 text-xs">
                  <span
                    className={cn(
                      "h-1.5 w-1.5 shrink-0 rounded-full",
                      actual.estado === "asesor" ? "bg-amber-500" : "bg-accent",
                    )}
                  />
                  {actual.estado === "asesor" ? (
                    <span className="text-amber-700 dark:text-amber-400">
                      Bot en pausa ·{" "}
                      {actual.asesor_id
                        ? `la lleva ${actual.asesor}${actual.asesor_id === yo ? " (tú)" : ""}`
                        : (actual.motivo ?? "nadie la ha tomado")}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">El bot está contestando</span>
                  )}
                </p>
              </div>
              {actual.estado === "asesor" && (
                <Button variant="secondary" onClick={() => controlar(false)} aria-label="Devolver al bot" className="shrink-0 px-3">
                  <Bot className="h-4 w-4" />
                  <span className={cn(actual.asesor_id !== yo && "hidden sm:inline")}>Devolver al bot</span>
                </Button>
              )}
              {(actual.estado === "bot" || actual.asesor_id !== yo) && (
                <Button variant="accent" onClick={() => controlar(true)} className="shrink-0 px-3">
                  <Hand className="h-4 w-4" />
                  Tomar
                </Button>
              )}
            </div>

            {varios && (
              <div role="group" aria-label="Ver mensajes de" className="flex flex-wrap gap-1.5 border-b border-border px-4 py-2">
                {[null, ...grupo.convs.map((c) => c.clave)].map((k) => (
                  <Chip key={k ?? "todos"} activo={filtro === k} onClick={() => setFiltro(k)}>
                    {k ? quienPorClave.get(k) : "Todos"}
                  </Chip>
                ))}
              </div>
            )}

            <div
              ref={cajaRef}
              onScroll={(e) => {
                const c = e.currentTarget;
                alFinal.current = c.scrollHeight - c.scrollTop - c.clientHeight < 80;
              }}
              // The layout effect keeps the place; the browser's own anchoring would add to it.
              className="min-h-0 flex-1 overflow-y-auto bg-page px-3 py-4 [overflow-anchor:none] lg:px-6"
            >
              <div className="mx-auto max-w-4xl space-y-2.5">
                {hayMas === null ? (
                  <p className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" /> Trayendo mensajes…
                  </p>
                ) : hayMas ? (
                  <div className="flex justify-center pb-2">
                    <Button variant="secondary" onClick={verAnteriores} loading={cargandoMas}>
                      Ver mensajes anteriores
                    </Button>
                  </div>
                ) : (
                  <p className="pb-2 text-center text-xs text-muted-foreground">Aquí empieza la conversación</p>
                )}
                {visibles.map((m, i) => (
                  <div key={m.id} className="space-y-2.5">
                    {(i === 0 || diaDe(visibles[i - 1].created_at) !== diaDe(m.created_at)) && (
                      <p className="py-2 text-center text-xs font-medium text-muted-foreground">
                        {tituloDia(m.created_at)}
                      </p>
                    )}
                    <Burbuja
                      m={m}
                      quien={varios && m.rol === "user" ? quienPorClave.get(m.numero) : undefined}
                      onEnsenar={puedeEnsenar && m.rol === "assistant" ? () => setEnsenar(m) : undefined}
                    />
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-1.5 border-t border-border p-3">
              {varios && (
                <Select
                  value={actual.clave}
                  onValueChange={(v) => v && setDestino(String(v))}
                  items={Object.fromEntries(grupo.convs.map((c) => [c.clave, `Responder a ${quienDe(c)}`]))}
                >
                  <SelectTrigger aria-label="Responder a" className="lg:h-9">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {grupo.convs.map((c) => (
                      <SelectItem key={c.clave} value={c.clave}>
                        Responder a {quienDe(c)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              <div className="flex items-end gap-2">
                <textarea
                  rows={1}
                  value={texto}
                  onChange={(e) => setTexto(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      enviar();
                    }
                  }}
                  aria-label="Mensaje"
                  placeholder="Escribe un mensaje"
                  disabled={enviando}
                  className="field-sizing-content max-h-36 min-h-11 w-full resize-none rounded-lg border border-border bg-background px-3 py-2.5 text-base placeholder:text-muted-foreground focus:border-ring focus:outline-hidden focus:ring-2 focus:ring-ring/10 disabled:opacity-50 sm:text-sm"
                />
                <Button
                  onClick={enviar}
                  loading={enviando}
                  disabled={!texto.trim()}
                  aria-label="Enviar"
                  className="h-11 w-11 shrink-0 px-0"
                >
                  {!enviando && <Send className="h-4 w-4" />}
                </Button>
              </div>
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs text-muted-foreground">
                  {actual.estado === "bot" && "Al enviar tomas el control y el bot queda en pausa."}
                </p>
                {!actual.proveedor && (
                  <button
                    type="button"
                    onClick={moverCobranza}
                    className="min-h-9 shrink-0 cursor-pointer rounded-lg px-2 text-xs font-medium text-muted-foreground underline underline-offset-2 hover:text-foreground"
                  >
                    {actual.cobranza ? "Quitar de Cobranza" : "Pasar a Cobranza"}
                  </button>
                )}
              </div>
            </div>
          </>
        )}
      </div>
      {puedeEnsenar && (
        <EnsenarDrawer
          clave={ensenar?.numero ?? actual?.clave ?? ""}
          mensajeId={ensenar?.id ?? null}
          onClose={() => setEnsenar(null)}
          onListo={() => {
            setEnsenar(null);
            refrescar();
          }}
        />
      )}
    </div>
  );
}

function Chip({ activo, onClick, children }: { activo: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={activo}
      onClick={onClick}
      className={cn(
        "min-h-9 cursor-pointer rounded-full border px-3 text-xs font-medium transition-colors",
        activo ? "border-foreground bg-foreground text-background" : "border-border hover:bg-muted",
      )}
    >
      {children}
    </button>
  );
}

/** WhatsApp's own *bold*, and links that open. */
function conFormato(t: string) {
  return t.split(/(\*[^*\n]+\*|https?:\/\/[^\s*]+)/).map((p, i) =>
    i % 2 === 0 ? (
      p
    ) : p.startsWith("*") ? (
      <strong key={i}>{p.slice(1, -1)}</strong>
    ) : (
      <a key={i} href={p} target="_blank" rel="noreferrer" className="underline underline-offset-2">
        {p}
      </a>
    ),
  );
}

// Three voices, three FILLS — not three pale tints.
//
// The first version used bg-muted (96% lightness), accent-soft (96%) and
// brand-soft (95%) on a 100% white card: the same near-white three times over,
// separated only by hue. Who said what is the entire reason this screen exists,
// so the difference has to survive a glance on a shop phone in daylight.
//
// The thread sits on a tinted canvas so the customer's white bubble reads as an
// object on it, and the two outgoing voices carry saturated fills.
const VOZ = {
  user: {
    etiqueta: "Cliente",
    Icono: User,
    burbuja: "bg-background border border-border text-foreground rounded-bl-md",
    meta: "text-muted-foreground",
  },
  assistant: {
    etiqueta: "Agente",
    Icono: Bot,
    // emerald-700, not the --accent token (emerald-600). White on 600 measures
    // 3.77:1, under the 4.5:1 floor for body text; 700 gives 5.48:1. The token
    // stays as it is — it is a system colour for money and availability, and
    // narrowing it to satisfy this one surface would be the wrong trade.
    // Dark mode inverts: a light fill with near-black text, 7.75:1.
    burbuja:
      "bg-emerald-700 text-white dark:bg-emerald-400 dark:text-emerald-950 rounded-br-md",
    meta: "text-white/75 dark:text-emerald-950/70",
  },
  asesor: {
    etiqueta: "Asesor",
    Icono: Hand,
    burbuja: "bg-primary text-primary-foreground rounded-br-md",
    meta: "text-primary-foreground/75",
  },
} as const;

function Burbuja({ m, quien, onEnsenar }: { m: MensajeBandeja; quien?: string; onEnsenar?: () => void }) {
  const delCliente = m.rol === "user";
  const v = VOZ[m.rol] ?? VOZ.assistant;
  const { Icono } = v;
  const contenido = sinNotas(m.contenido);
  const foto = contenido.startsWith("[foto] ");
  return (
    <div className={cn("flex", delCliente ? "justify-start" : "justify-end")}>
      <div
        className={cn(
          "max-w-[78%] rounded-2xl px-3.5 py-2 text-sm shadow-sm",
          v.burbuja,
        )}
      >
        <p className="whitespace-pre-wrap wrap-break-word leading-relaxed">
          {foto && <ImageIcon aria-label="Foto" className="mr-1.5 inline h-4 w-4 align-text-bottom" />}
          {conFormato(foto ? contenido.slice(7) : contenido)}
        </p>
        <p className={cn("mt-1 flex items-center gap-1 text-[11px]", v.meta)}>
          <Icono className="h-3 w-3" />
          {quien ?? v.etiqueta} · {hora(m.created_at)}
        </p>
      </div>
      {onEnsenar && (
        // Under every agent reply: teach it right where it missed.
        <button
          type="button"
          onClick={onEnsenar}
          aria-label="Enseñarle al agente a partir de esta respuesta"
          className="ml-1.5 flex h-9 shrink-0 cursor-pointer items-center gap-1 self-end rounded-full border border-brand/60 bg-background px-2.5 text-xs font-semibold text-brand-foreground hover:bg-brand-soft"
        >
          <Lightbulb className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Enseñarle</span>
        </button>
      )}
    </div>
  );
}
