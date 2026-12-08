"use client";

import { Suspense, use, useState } from "react";
import Link from "next/link";
// usePathname is legal INSIDE a Suspense boundary; NavList renders under one.
import { usePathname } from "next/navigation";
import { useAuth, UserButton, SignInButton, SignUpButton } from "@clerk/nextjs";
import {
  Banknote,
  ArrowLeftRight,
  Boxes,
  ShoppingCart,
  HandCoins,
  BarChart3,
  Settings,
  Lightbulb,
  Library,
  Headset,
  Calculator,
  Wallet,
  Users,
  Package,
  ScanBarcode,
  ShieldCheck,
  FileText,
  Truck,
  ShoppingBag,
  ShieldAlert,
  ClipboardList,
  ClipboardCheck,
  Menu,
  X,
  PanelLeftClose,
  PanelLeftOpen,
  Sparkles,
  Presentation as PresentationIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Tooltip } from "@base-ui/react/tooltip";
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer";
import { PERMISO_CONTEOS, type Permiso } from "@/lib/permissions";
import { Logo } from "@/components/logo";
import { AsesorNavBadge } from "@/components/asesor-nav-badge";
import { ThemeToggle } from "@/components/theme-toggle";
import { MARCA } from "@/lib/marca";

// Nav grouped into sections — a flat list of 12 got unwieldy in a top bar, and a
// sidebar has the vertical room to label the groups. Each link names the permiso
// that reveals it (admin_total always sees everything); links/groups the user's
// role doesn't grant are hidden.
const GRUPOS: {
  label: string;
  links: {
    href: string;
    label: string;
    icon: typeof Boxes;
    permiso?: Permiso;
    /** Shown instead, to whoever lacks `permiso` but has this one. */
    alterno?: { permiso: Permiso; href: string };
  }[];
}[] = [
  {
    label: "Operación",
    links: [
      { href: "/pos", label: "POS", icon: ScanBarcode, permiso: "pos_vender" },
      // Ruli: "Ventas" is what each seller sold; the old screen (money that
      // came in) is "Caja", for who handles returns and the register.
      ...(MARCA.id === "ruli"
        ? [
            { href: "/mis-ventas", label: "Ventas", icon: ShoppingCart, permiso: "pos_vender" as const },
            { href: "/ventas", label: "Caja", icon: Banknote, permiso: "devoluciones" as const },
          ]
        : [{ href: "/ventas", label: "Ventas", icon: ShoppingCart, permiso: "pos_vender" as const }]),
      { href: "/cotizaciones", label: "Cotizaciones", icon: FileText, permiso: "cotizar" },
      { href: "/pedidos", label: "Pedidos", icon: Package, permiso: "surtir" },
      { href: "/surtido", label: "Por surtir", icon: ClipboardList, permiso: "surtir" },
      // Deliveries by QR exist only in Ruli.
      ...(MARCA.id === "ruli" ? [{ href: "/entregas", label: "Mis entregas", icon: Truck, permiso: "repartir" as const }] : []),
      { href: "/requisiciones", label: "Requisiciones", icon: ClipboardCheck, permiso: "abastecer" },
      { href: "/fiados", label: "Notas de crédito", icon: HandCoins, permiso: "pos_vender" },
      // Ruli turned layaway off.
      ...(MARCA.id === "ruli" ? [] : [{ href: "/adelantos", label: "Adelantos", icon: Wallet, permiso: "pos_vender" as const }]),
      { href: "/asesor", label: "Asesor", icon: Headset, permiso: "pos_vender" },
    ],
  },
  {
    label: "Catálogo",
    links: [
      { href: "/inventario", label: "Inventario", icon: Boxes, permiso: "inventario_ver" },
      { href: "/catalogo", label: "Catálogo", icon: Library, permiso: "inventario_ver" },
      { href: "/traspasos", label: "Traspasos", icon: ArrowLeftRight, permiso: "inventario_gestionar" },
      { href: "/conteos", label: "Conteos", icon: ClipboardList, permiso: PERMISO_CONTEOS },
      { href: "/proveedores", label: "Proveedores", icon: Truck, permiso: "abastecer" },
      { href: "/compras", label: "Compras", icon: ShoppingBag, permiso: "abastecer" },
      { href: "/garantias", label: "Garantías", icon: ShieldAlert, permiso: "inventario_gestionar" },
      { href: "/clientes", label: "Clientes", icon: Users, permiso: "pos_vender" },
    ],
  },
  {
    label: "Finanzas",
    links: [
      { href: "/caja", label: MARCA.id === "ruli" ? "Corte" : "Caja", icon: Calculator, permiso: "corte_ver", alterno: { permiso: "caja_cuadre", href: "/caja/cuadre" } },
      ...(MARCA.id === "ruli"
        ? [{ href: "/cobros", label: "Cobros", icon: HandCoins, permiso: "caja_cuadre" as const, alterno: { permiso: "cobros_bancos" as const, href: "/cobros" } }]
        : []),
      { href: "/movimientos", label: "Movimientos", icon: Banknote, permiso: "caja_movimientos" },
      { href: "/reportes", label: "Reportes", icon: BarChart3, permiso: "corte_ver" },
      { href: "/asistente", label: "Asistente", icon: Sparkles, permiso: "ventas_ver" },
      { href: "/dashboards", label: "Dashboards", icon: PresentationIcon, permiso: "ventas_ver" },
    ],
  },
  {
    label: "Sistema",
    links: [
      { href: "/usuarios", label: "Usuarios", icon: ShieldCheck, permiso: "usuarios_gestionar" },
      { href: "/agente", label: "Lo que sabe el agente", icon: Lightbulb, permiso: "admin_total" },
      // No permiso: everyone needs their own device push + notification prefs.
      { href: "/configuracion", label: "Configuración", icon: Settings },
    ],
  },
];

function NavList({ permisos, onNavigate }: { permisos: Set<string>; onNavigate?: () => void }) {
  const pathname = usePathname();
  const puede = (p?: Permiso) => !p || permisos.has("admin_total") || permisos.has(p);
  const grupos = GRUPOS.map((g) => ({
    ...g,
    links: g.links.flatMap((l) =>
      puede(l.permiso) ? [l] : l.alterno && puede(l.alterno.permiso) ? [{ ...l, href: l.alterno.href }] : [],
    ),
  })).filter(
    (g) => g.links.length > 0,
  );
  return (
    <Tooltip.Provider delay={120}>
    <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4 nav-compacto:xl:px-2">
      {grupos.map((g) => (
        <div key={g.label}>
          <p className="mb-1 px-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/70 nav-compacto:xl:sr-only">
            {g.label}
          </p>
          <div className="space-y-0.5">
            {g.links.map(({ href, label, icon: Icon }) => {
              const active = pathname.startsWith(href);
              return (
                <Tooltip.Root key={href}>
                <Tooltip.Trigger
                  render={<Link href={href} onClick={onNavigate} aria-current={active ? "page" : undefined} />}
                  className={cn(
                    "relative flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors nav-compacto:xl:justify-center",
                    active
                      ? "bg-muted text-foreground"
                      : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="min-w-0 flex-1 truncate nav-compacto:xl:sr-only">{label}</span>
                  {href === "/asesor" && (
                    <span className="nav-compacto:xl:absolute nav-compacto:xl:-right-1 nav-compacto:xl:-top-1">
                      <AsesorNavBadge />
                    </span>
                  )}
                </Tooltip.Trigger>
                {/* Only the folded rail needs names beside its icons. */}
                <Tooltip.Portal>
                  <Tooltip.Positioner side="right" sideOffset={10} className="z-50 hidden nav-compacto:xl:block">
                    <Tooltip.Popup className="origin-(--transform-origin) rounded-md bg-foreground px-2.5 py-1.5 text-xs font-medium text-background shadow-pop transition-[transform,opacity] duration-150 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0">
                      {label}
                    </Tooltip.Popup>
                  </Tooltip.Positioner>
                </Tooltip.Portal>
                </Tooltip.Root>
              );
            })}
          </div>
        </div>
      ))}
    </nav>
    </Tooltip.Provider>
  );
}

/**
 * Resolves the permisos promise the layout hands down, inside its own Suspense.
 *
 * The links are the ONLY thing in the shell that needs the user's role, so the
 * links are the only thing that waits for it. The chrome around them is static
 * and prerenders; awaiting in the layout instead would hold every route's first
 * paint hostage to a Clerk round trip.
 */
function NavListAsync({
  permisos,
  onNavigate,
}: {
  permisos: Promise<string[]>;
  onNavigate?: () => void;
}) {
  return <NavList permisos={new Set(use(permisos))} onNavigate={onNavigate} />;
}

function NavFallback() {
  return (
    <nav aria-hidden className="flex-1 space-y-3 overflow-hidden px-3 py-4">
      {Array.from({ length: 7 }, (_, i) => (
        <div key={i} className="h-8 animate-pulse rounded-lg bg-muted/60" />
      ))}
    </nav>
  );
}

export function AppShell({
  children,
  permisos,
}: {
  children: React.ReactNode;
  permisos: Promise<string[]>;
}) {
  const [open, setOpen] = useState(false);

  // No usePathname here: reading the URL in the root shell blocks the
  // prerendered shell of every route (the value only exists at runtime).
  // Which pages carry this chrome is a structural fact — this component is
  // rendered by the (app) layout and nowhere else — so the old runtime check
  // for /tienda and /cotizacion became the route tree itself. The drawer
  // closes via NavList's onNavigate instead of watching the path.

  return (
    <>
      {(
        <>
          {/* Desktop sidebar — fixed, so main just pads left to clear it. */}
          <aside className="fixed inset-y-0 left-0 z-30 hidden w-56 flex-col border-r border-border bg-background nav-compacto:w-16 xl:flex">
            <div className="brand-gradient h-[2px] w-full" />
            <div className="flex h-[52px] shrink-0 items-center justify-between gap-2 border-b border-border px-4 nav-compacto:justify-center nav-compacto:px-2">
              <Link href="/" aria-label={`${MARCA.nombre} — inicio`} className="nav-compacto:hidden">
                <Logo className="h-6 w-auto text-foreground" />
              </Link>
              <button
                type="button"
                onClick={alternarNav}
                aria-label="Encoger o expandir el menú"
                title="Encoger o expandir el menú"
                className="cursor-pointer rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <PanelLeftClose className="h-4 w-4 nav-compacto:hidden" />
                <PanelLeftOpen className="hidden h-4 w-4 nav-compacto:block" />
              </button>
            </div>
            <Suspense fallback={<NavFallback />}>
              <NavListAsync permisos={permisos} />
            </Suspense>
            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border p-3 nav-compacto:flex-col nav-compacto:px-2">
              <span className="nav-compacto:hidden">
                <UserButton showName />
              </span>
              <span className="hidden nav-compacto:block">
                <UserButton />
              </span>
              <ThemeToggle />
            </div>
          </aside>

          {/* Mobile top bar */}
          <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-border bg-background/80 px-3 backdrop-blur-sm xl:hidden">
            <div className="brand-gradient absolute inset-x-0 top-0 h-[2px]" />
            <button
              onClick={() => setOpen(true)}
              aria-label="Abrir menú"
              className="cursor-pointer rounded-lg p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <Menu className="h-5 w-5" />
            </button>
            <Link href="/" className="flex items-center" aria-label={`${MARCA.nombre} — inicio`}>
              <Logo className="h-6 w-auto text-foreground" />
            </Link>
            <div className="ml-auto flex items-center gap-1">
              <ThemeToggle />
              <UserButton />
            </div>
          </header>

          {/* Mobile drawer */}
          <Drawer open={open} onOpenChange={setOpen} swipeDirection="left">
            <DrawerContent className="xl:hidden data-[swipe-direction=left]:w-[min(16rem,82vw)]">
              <div className="flex h-14 shrink-0 items-center justify-between border-b border-border px-4">
                <Logo className="h-6 w-auto text-foreground" />
                <DrawerTitle className="sr-only">Menú</DrawerTitle>
                <button
                  onClick={() => setOpen(false)}
                  aria-label="Cerrar menú"
                  className="cursor-pointer rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <Suspense fallback={<NavFallback />}>
                <NavListAsync permisos={permisos} onNavigate={() => setOpen(false)} />
              </Suspense>
            </DrawerContent>
          </Drawer>

          <main className="min-w-0 xl:pl-56 nav-compacto:xl:pl-16">{children}</main>
        </>
      )}
    </>
  );
}

/** Pure DOM + CSS: nothing in React needs to re-render when the menu folds. */
function alternarNav() {
  const html = document.documentElement;
  const compacto = html.dataset.nav !== "compacto";
  if (compacto) html.dataset.nav = "compacto";
  else delete html.dataset.nav;
  try {
    localStorage.setItem("nav_compacto", compacto ? "1" : "0");
  } catch {
    // Private mode: the choice just isn't remembered.
  }
}

/** The signed-out header: the landing page and /sin-acceso, nothing else. */
export function HeaderPublico({ children }: { children: React.ReactNode }) {
  return (
        <div className="min-h-screen">
          <header className="sticky top-0 z-30 border-b border-border bg-background/80 backdrop-blur-sm">
            <div className="brand-gradient h-[2px] w-full" />
            <div className="mx-auto flex h-14 max-w-6xl items-center gap-2 px-3 sm:px-6">
              <Link href="/" className="flex shrink-0 items-center" aria-label={`${MARCA.nombre} — inicio`}>
                <Logo className="h-6 w-auto text-foreground" />
              </Link>
              <div className="ml-auto flex items-center gap-2">
                <ThemeToggle />
                <Link
                  href="/tienda"
                  className="cursor-pointer rounded-lg px-3 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
                >
                  Catálogo
                </Link>
                <SignInButton mode="modal">
                  <button className="cursor-pointer rounded-lg px-3 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground">
                    Entrar
                  </button>
                </SignInButton>
                <SignUpButton mode="modal">
                  <button className="cursor-pointer rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90">
                    Crear cuenta
                  </button>
                </SignUpButton>
              </div>
            </div>
          </header>
          <main>{children}</main>
        </div>
  );
}
