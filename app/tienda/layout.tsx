import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { Archivo, Poppins } from "next/font/google";
import {
  MonitorSmartphone,
  Wrench,
  ShieldCheck,
  Phone,
  Clock,
  MessageCircle,
  MapPin,
  UserRound,
} from "lucide-react";
import { getTiendaInfo } from "@/modules/config/lib";
import { TiendaInfoProvider } from "@/modules/tienda/TiendaInfoProvider";
import { CartProvider } from "@/modules/tienda/CartProvider";
import { PreciosClienteProvider } from "@/modules/tienda/PreciosCliente";
import { CartButton } from "@/modules/tienda/CartDrawer";
import { BuscadorEncabezado } from "@/modules/tienda/BuscadorEncabezado";
import { MARCA } from "@/lib/marca";
import { PortalesDentro } from "@/components/ui/portal-container";
import { prettyPhone, waHref } from "@/lib/wa-tienda";

const display = Poppins({
  subsets: ["latin"],
  weight: ["500", "600", "700"],
  variable: "--font-display",
  display: "swap",
});

// Ruli's store: warm paper page with graphite text (.tienda-clara in
// globals.css), the sign's red only for actions. Header and footer stay dark
// (`dark tienda-oscura`) so the landing's white logo and wide Archivo carry over.
const RULI = MARCA.id === "ruli";
const archivo = Archivo({ subsets: ["latin"], axes: ["wdth"], variable: "--font-archivo" });

export const metadata: Metadata = {
  // The template names the shop once, for every page under /tienda. A product
  // page only has to say what it is — and it can't accidentally introduce
  // itself as "Fiable", which is what this app is called internally, not what
  // the storefront is called to a customer.
  title: {
    default: `${MARCA.tienda.nombre} — ${MARCA.tienda.tagline}`,
    template: `%s | ${MARCA.tienda.nombre}`,
  },
  description: MARCA.tienda.descripcion,
};

// A phone screen means nothing over a counter selling suspension parts. Keyed
// by brand here rather than stored in MARCA: an icon is a component, and
// putting components in what is otherwise plain data would drag the whole
// icon library into every module that reads a brand name.
const ICONO_TIENDA = { fiable: MonitorSmartphone, ruli: Wrench }[MARCA.id];

// Two-tone on the first space, so a two-word shop name keeps the split without
// the name having to be stored pre-cut. A single-word name simply renders whole.
const [PRIMERA, ...RESTO] = MARCA.tienda.nombre.split(" ");
const SEGUNDA = RESTO.join(" ");

function Wordmark({ light = false }: { light?: boolean }) {
  if (RULI)
    return (
      <Link href="/" className="flex shrink-0 items-center" aria-label={`${MARCA.tienda.nombre} — inicio`}>
        {/* eslint-disable-next-line @next/next/no-img-element -- static brand asset in public/, sized by height */}
        <img src="/landing/ruli-logo-blanco.webp" alt={MARCA.tienda.nombre} width={640} height={320} className="h-8 w-auto sm:h-9" />
      </Link>
    );
  return (
    <Link href="/tienda" className="flex items-center gap-2" aria-label={MARCA.tienda.nombre}>
      <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-tienda-600 text-white shadow-sm shadow-tienda-600/30">
        <ICONO_TIENDA className="h-5 w-5" />
      </span>
      <span className="text-lg font-semibold tracking-tight [font-family:var(--font-display)]">
        <span className={light ? "text-tienda-300" : "text-tienda-700 dark:text-tienda-300"}>{PRIMERA}</span>
        {SEGUNDA ? " " : null}
        <span className={light ? "text-white" : "text-foreground"}>{SEGUNDA}</span>
      </span>
    </Link>
  );
}

export default async function TiendaLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const whatsapp = process.env.STORE_WHATSAPP ?? null;
  const tel = prettyPhone(whatsapp);
  // Read once here and provided to the whole storefront: the cards, the
  // checkout and the pickup pass are client components and cannot read it
  // themselves.
  const tienda = await getTiendaInfo();

  return (
    <CartProvider>
    <PreciosClienteProvider>
    <TiendaInfoProvider valor={tienda}>
    <div
      className={
        RULI
          ? `${archivo.variable} [--font-display:var(--font-archivo)] tienda-clara flex min-h-screen flex-col bg-[#f3f1ec] text-foreground [font-family:var(--font-archivo),system-ui,sans-serif]`
          : `${display.variable} flex min-h-screen flex-col bg-[#f5f8ff] text-foreground`
      }
    >
      <PortalesDentro>
      {/* Utility bar — not on phones: the same promises sit on the product
          page and at the foot of the catalog, and here they cost 36px above
          the search on every screen. */}
      <div className={RULI ? "hidden" : "hidden bg-linear-to-r from-tienda-800 to-tienda-900 text-tienda-50 sm:block"}>
        <div className="mx-auto flex h-9 max-w-6xl items-center justify-between px-4 text-xs sm:px-6">
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5" />
            {[
              tienda.garantiaDias != null && `${tienda.garantiaDias} días de garantía`,
              tienda.entregaDias && `Entrega en ${tienda.entregaDias}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
          <div className="flex items-center gap-4">
            {tienda.horario && (
              <span className="hidden items-center gap-1.5 sm:inline-flex">
                <Clock className="h-3.5 w-3.5" />
                {tienda.horario}
              </span>
            )}
            {tel && (
              <a
                href={waHref(whatsapp)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 font-medium transition-colors hover:text-white"
              >
                <Phone className="h-3.5 w-3.5" />
                {tel}
              </a>
            )}
          </div>
        </div>
      </div>

      {/* Header */}
      <header
        className={`sticky top-0 z-30 border-b border-border backdrop-blur-sm ${RULI ? "dark tienda-oscura bg-[#1e2226]/95 text-foreground" : "bg-white/85"}`}
      >
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6 xl:max-w-7xl">
          <Wordmark />
          {/* Desktop search. Suspense: it reads the URL's query, and without a
              boundary that read would make the whole storefront shell dynamic. */}
          <div className="hidden min-w-0 max-w-2xl flex-1 lg:block">
            <Suspense fallback={<div className="h-12 rounded-xl border border-border bg-background" />}>
              <BuscadorEncabezado />
            </Suspense>
          </div>
          <div className="flex shrink-0 items-center gap-4">
            <span className="hidden items-center gap-1.5 text-xs font-medium text-muted-foreground xl:inline-flex">
              <MapPin className="h-3.5 w-3.5 text-tienda-500" />
              {tienda.ciudad ? `${tienda.ciudad} · ` : ""}Envíos a todo México
            </span>
            <a
              href={waHref(whatsapp)}
              target="_blank"
              rel="noopener noreferrer"
              className={
                RULI
                  ? "inline-flex h-10 items-center gap-2 rounded-xl border border-white/25 px-4 text-sm font-semibold transition-colors hover:border-white/60"
                  : "inline-flex h-10 items-center gap-2 rounded-xl bg-green-600 px-4 text-sm font-semibold text-white shadow-sm shadow-green-600/30 transition-colors hover:bg-green-700"
              }
            >
              <MessageCircle className="h-4 w-4" />
              <span className="hidden sm:inline">WhatsApp</span>
            </a>
            {RULI && (
              <Link
                href="/tienda/cuenta"
                aria-label="Mi cuenta"
                title="Mi cuenta"
                className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-white/25 transition-colors hover:border-white/60"
              >
                <UserRound className="h-4 w-4" />
              </Link>
            )}
            <CartButton />
          </div>
        </div>
      </header>

      <main className="flex-1">{children}</main>

      {/* Footer */}
      <footer className={`mt-8 border-t border-border ${RULI ? "dark tienda-oscura bg-[#1e2226] text-foreground" : "bg-background"}`}>
        <div className="mx-auto grid max-w-6xl gap-6 px-4 py-10 sm:grid-cols-2 sm:px-6 lg:grid-cols-4">
          <div className="sm:col-span-2 lg:col-span-1">
            <Wordmark />
            <p className="mt-3 max-w-xs text-xs leading-relaxed text-muted-foreground">
              {MARCA.tienda.descripcion}
            </p>
          </div>
          <FooterCol
            title="Catálogo"
            items={
              RULI
                ? [
                    ["Buscar por carro", "/#carro"],
                    ["Todo el catálogo", "/tienda"],
                  ]
                : [
                    ["Pantallas", "/tienda?cat=pantallas"],
                    ["Todo el catálogo", "/tienda"],
                  ]
            }
          />
          <FooterCol
            title="Ayuda"
            items={[
              ["Contacto por WhatsApp", waHref(whatsapp)],
              ["Garantía", waHref(whatsapp)],
            ]}
          />
          <div>
            <h3 className="text-sm font-semibold text-foreground">Contacto</h3>
            <ul className="mt-3 space-y-2 text-xs text-muted-foreground">
              {tel && (
                <li className="flex items-center gap-1.5">
                  <Phone className="h-3.5 w-3.5 text-tienda-500" />
                  {tel}
                </li>
              )}
              {tienda.direccion && (
                <li className="flex items-start gap-1.5">
                  <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-tienda-500" />
                  {tienda.direccion}
                </li>
              )}
              {tienda.horario && (
                <li className="flex items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5 text-tienda-500" />
                  {tienda.horario}
                </li>
              )}
            </ul>
          </div>
        </div>
        <div className="border-t border-border">
          <p className="mx-auto max-w-6xl px-4 py-4 text-center text-xs text-muted-foreground sm:px-6">
            © {MARCA.tienda.nombre}. Precios sujetos a disponibilidad.
          </p>
        </div>
      </footer>
      </PortalesDentro>
    </div>
    </TiendaInfoProvider>
    </PreciosClienteProvider>
    </CartProvider>
  );
}

function FooterCol({
  title,
  items,
}: {
  title: string;
  items: [string, string][];
}) {
  return (
    <div>
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      <ul className="mt-3 space-y-2 text-xs text-muted-foreground">
        {items.map(([label, href]) => (
          <li key={label}>
            <Link
              href={href}
              className="transition-colors hover:text-tienda-700 dark:text-tienda-300"
              target={href.startsWith("http") ? "_blank" : undefined}
            >
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
