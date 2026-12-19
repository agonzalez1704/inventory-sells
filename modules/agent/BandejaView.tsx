"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Bot, Send, User, Hand, MessageSquare, Loader2, Lightbulb } from "lucide-react";
import { cn } from "@/lib/utils";
import { Card } from "@/components/ui/card";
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
  responder,
  type ConversacionBandeja,
  type MensajeBandeja,
} from "./bandeja-actions";
import { EnsenarDrawer } from "./EnsenarDrawer";

// How often the open thread and the list re-read. Polling rather than a
// realtime subscription: a shop has a handful of live conversations, and this
// needs no new infrastructure to keep working.
const REFRESCO_MS = 5000;

const hora = (iso: string) =>
  new Date(iso).toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" });
const fecha = (iso: string) => {
  const d = new Date(iso);
  const hoy = new Date();
  const mismoDia = d.toDateString() === hoy.toDateString();
  return mismoDia
    ? hora(iso)
    : d.toLocaleDateString("es-MX", { day: "2-digit", month: "short" });
};

/** One customer's numbers together (a workshop's mechanics); unknown numbers alone. */
type Grupo = {
  key: string;
  nombre: string;
  /** Newest first, like the list they come from. */
  convs: ConversacionBandeja[];
};

const nombreDe = (c: ConversacionBandeja) =>
  c.cliente_nombre ?? c.telefono ?? (c.username ? `@${c.username}` : c.clave);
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

export function BandejaView({
  inicial,
  abrir = null,
  puedeEnsenar = false,
}: {
  /** A conversation to open on arrival (?chat=), from a notification. */
  abrir?: string | null;
  inicial: ConversacionBandeja[];
  /** Admins can teach the agent from any of its replies. */
  puedeEnsenar?: boolean;
}) {
  const [convs, setConvs] = useState(inicial);
  const grupos = useMemo(() => agrupar(convs), [convs]);
  const [sel, setSel] = useState<string | null>(
    (grupos.find((g) => g.convs.some((c) => c.clave === abrir)) ?? grupos[0])?.key ?? null,
  );
  const grupo = grupos.find((g) => g.key === sel) ?? null;
  // Which of the group's numbers the reply goes to; default its newest.
  const [destino, setDestino] = useState<string | null>(null);
  // Only one number's messages, or all of them.
  const [filtro, setFiltro] = useState<string | null>(null);
  const [hilo, setHilo] = useState<MensajeBandeja[]>([]);
  const [texto, setTexto] = useState("");
  const [enviando, setEnviando] = useState(false);
  // The agent reply being taught from, if the panel is open.
  const [ensenar, setEnsenar] = useState<MensajeBandeja | null>(null);
  const finRef = useRef<HTMLDivElement>(null);

  const actual = grupo?.convs.find((c) => c.clave === destino) ?? grupo?.convs[0] ?? null;
  const claves = grupo?.convs.map((c) => c.clave).join(",") ?? "";
  const varios = (grupo?.convs.length ?? 0) > 1;
  const quienPorClave = new Map(grupo?.convs.map((c) => [c.clave, quienDe(c)]) ?? []);
  const visibles = filtro ? hilo.filter((m) => m.numero === filtro) : hilo;

  function elegir(key: string) {
    setSel(key);
    setDestino(null);
    setFiltro(null);
  }

  const refrescar = useCallback(async () => {
    try {
      const [lista, mensajes] = await Promise.all([
        listarConversaciones(),
        claves ? verHilo(claves.split(",")) : Promise.resolve([]),
      ]);
      setConvs(lista);
      if (claves) setHilo(mensajes);
    } catch {
      /* a failed poll is not worth a toast; the next one will land */
    }
  }, [claves]);

  useEffect(() => {
    refrescar();
    const t = setInterval(refrescar, REFRESCO_MS);
    return () => clearInterval(t);
  }, [refrescar]);

  // Follow the conversation as it grows, the way a chat should.
  useEffect(() => {
    finRef.current?.scrollIntoView({ block: "end" });
  }, [visibles.length]);

  async function alternarControl() {
    if (!actual) return;
    const tomar = actual.estado === "bot";
    try {
      unwrap(await tomarConversacion(actual.clave, tomar));
      toast.success(tomar ? "Tomaste la conversación" : "Devuelta al bot");
      refrescar();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Error");
    }
  }

  async function enviar() {
    if (!actual || !texto.trim()) return;
    setEnviando(true);
    const cuerpo = texto.trim();
    setTexto("");
    try {
      unwrap(await responder(actual.clave, cuerpo));
      await refrescar();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "No se pudo enviar");
      setTexto(cuerpo); // don't lose what they wrote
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
    <div className="grid gap-4 lg:grid-cols-3">
      {/* Lista */}
      <Card className="overflow-hidden lg:col-span-1">
        <ul className="max-h-[70vh] divide-y divide-border overflow-y-auto">
          {grupos.map((g) => {
            const c = g.convs[0];
            return (
              <li key={g.key}>
                <button
                  onClick={() => elegir(g.key)}
                  className={cn(
                    "relative w-full cursor-pointer py-3 pl-4 pr-4 text-left transition-colors duration-150 hover:bg-muted/60",
                    // A left rail marks the selection: a background alone reads as
                    // hover, and on a long list you lose your place.
                    sel === g.key &&
                      "bg-muted before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-accent",
                  )}
                >
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">{g.nombre}</span>
                    {g.convs.some((x) => x.estado === "asesor") && <Badge tone="warning">Asesor</Badge>}
                    <span className="shrink-0 text-[11px] text-muted-foreground">
                      {fecha(c.ultimo_at)}
                    </span>
                  </div>
                  {g.convs.length > 1 && (
                    <p className="text-[11px] text-muted-foreground">{g.convs.length} números</p>
                  )}
                  <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
                    {c.ultimo_rol === "assistant" && <Bot className="h-3 w-3 shrink-0 text-accent" />}
                    {c.ultimo_rol === "asesor" && <Hand className="h-3 w-3 shrink-0" />}
                    <span className="truncate">
                      {g.convs.length > 1 && c.ultimo_rol === "user" && `${quienDe(c)}: `}
                      {c.ultimo_texto}
                    </span>
                  </p>
                </button>
              </li>
            );
          })}
        </ul>
      </Card>

      {/* Hilo */}
      <Card className="flex max-h-[70vh] flex-col overflow-hidden lg:col-span-2">
        {grupo && actual && (
          <>
            <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">
                  {grupo.nombre}
                  {varios && <span className="font-normal text-muted-foreground"> · {quienDe(actual)}</span>}
                </p>
                <p className="mt-0.5 flex items-center gap-1.5 text-xs">
                  <span
                    className={cn(
                      "h-1.5 w-1.5 shrink-0 rounded-full",
                      actual.estado === "asesor" ? "bg-amber-500" : "bg-accent",
                    )}
                  />
                  {actual.estado === "asesor" ? (
                    <span className="text-amber-700 dark:text-amber-400">
                      Bot en pausa · {actual.motivo ?? "tomada por un asesor"}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">El bot está contestando</span>
                  )}
                </p>
              </div>
              <Button
                variant={actual.estado === "asesor" ? "secondary" : "accent"}
                size="sm"
                onClick={alternarControl}
              >
                {actual.estado === "asesor" ? (
                  <>
                    <Bot className="h-4 w-4" />
                    Devolver al bot
                  </>
                ) : (
                  <>
                    <Hand className="h-4 w-4" />
                    Tomar control
                  </>
                )}
              </Button>
            </div>

            {varios && (
              <div role="tablist" aria-label="Ver mensajes de" className="flex flex-wrap gap-1.5 border-b border-border px-4 py-2">
                {[null, ...grupo.convs.map((c) => c.clave)].map((k) => (
                  <button
                    key={k ?? "todos"}
                    type="button"
                    role="tab"
                    aria-selected={filtro === k}
                    onClick={() => setFiltro(k)}
                    className={cn(
                      "min-h-9 cursor-pointer rounded-full border px-3 text-xs font-medium transition-colors",
                      filtro === k ? "border-foreground bg-foreground text-background" : "border-border hover:bg-muted",
                    )}
                  >
                    {k ? quienPorClave.get(k) : "Todos"}
                  </button>
                ))}
              </div>
            )}

            <div className="flex-1 space-y-2.5 overflow-y-auto bg-page p-4">
              {visibles.map((m) => (
                <Burbuja
                  key={m.id}
                  m={m}
                  quien={varios && m.rol === "user" ? quienPorClave.get(m.numero) : undefined}
                  onEnsenar={puedeEnsenar && m.rol === "assistant" ? () => setEnsenar(m) : undefined}
                />
              ))}
              <div ref={finRef} />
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
              <div className="flex gap-2">
                <Input
                  value={texto}
                  onChange={(e) => setTexto(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      enviar();
                    }
                  }}
                  placeholder="Escribe y el bot queda en pausa…"
                  disabled={enviando}
                />
                <Button onClick={enviar} loading={enviando} disabled={!texto.trim()}>
                  {enviando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                </Button>
              </div>
              {actual.estado === "bot" && (
                <p className="text-[11px] text-muted-foreground">
                  Al enviar tomas el control: si no, el bot seguiría contestando encima de ti.
                </p>
              )}
            </div>
          </>
        )}
      </Card>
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
  return (
    <div className={cn("flex", delCliente ? "justify-start" : "justify-end")}>
      <div
        className={cn(
          "max-w-[78%] rounded-2xl px-3.5 py-2 text-sm shadow-sm",
          v.burbuja,
        )}
      >
        <p className="whitespace-pre-wrap wrap-break-word leading-relaxed">{m.contenido.replace(/\n*⟦[^⟧]*⟧/g, "")}</p>
        <p className={cn("mt-1 flex items-center gap-1 text-[10px]", v.meta)}>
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
