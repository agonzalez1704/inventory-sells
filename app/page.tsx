import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import Link from "next/link";
import { SignInButton } from "@clerk/nextjs";
import { Camera, Boxes, ShoppingCart, ArrowRight } from "lucide-react";
import { Logo } from "@/components/logo";
import { HeaderPublico } from "@/components/app-shell";
import { rutaDeInicio } from "@/modules/dashboards/inicio";
import { getPermisos } from "@/lib/auth/profile";
import { MARCA } from "@/lib/marca";
import { urlCanonica } from "@/lib/url";
import { LandingRuli } from "@/modules/landing/LandingRuli";
import type { Metadata } from "next";

// Ruli's home is its storefront's front door, so it introduces the shop the
// way /tienda does. Fiable's stays the app's own landing.
export const metadata: Metadata =
  MARCA.id === "ruli"
    ? {
        title: `${MARCA.tienda.nombre} — ${MARCA.tienda.tagline}`,
        description: MARCA.tienda.descripcion,
        alternates: { canonical: "/" },
        openGraph: { siteName: MARCA.tienda.nombre, locale: "es_MX", images: ["/landing/ruli-carro.webp"] },
      }
    : {};

const features = [
  {
    icon: Camera,
    title: "Carga por foto",
    desc: "Sube una foto o Excel y la IA arma tu catálogo.",
  },
  {
    icon: Boxes,
    title: "Control de stock",
    desc: "Cada venta descuenta inventario. Sin sobreventa.",
  },
  {
    icon: ShoppingCart,
    title: "Ventas rápidas",
    desc: "Busca, agrega, cobra. Pensado para el mostrador.",
  },
];

import { Suspense } from "react";

/**
 * The signed-in redirect, streamed. Awaiting auth at the top of the page made
 * the landing — the most static page in the app — block its own prerender.
 * The hero paints immediately; a signed-in visitor is whisked to /inventario
 * the instant Clerk answers.
 */
async function RedirigirSiEntrado() {
  const { userId } = await auth();
  // Their chosen home dashboard, if they picked one.
  if (userId) {
    // A repartidor has no inventory to see: their deliveries are home.
    const perms = await getPermisos(userId);
    const inicio = !perms.has("inventario_ver") && perms.has("repartir") ? "/entregas" : "/inventario";
    redirect(await rutaDeInicio(userId, inicio));
  }
  return null;
}

export default function Home() {
  if (MARCA.id === "ruli") {
    return (
      <>
        <Suspense fallback={null}>
          <RedirigirSiEntrado />
        </Suspense>
        {/* The name Google prints above the result, instead of the bare domain. */}
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              "@context": "https://schema.org",
              "@type": "WebSite",
              name: MARCA.tienda.nombre,
              url: `${urlCanonica()}/`,
            }),
          }}
        />
        <LandingRuli />
      </>
    );
  }
  return (
    <>
    <Suspense fallback={null}>
      <RedirigirSiEntrado />
    </Suspense>
    <HeaderPublico>
    <div className="mx-auto max-w-5xl px-4 sm:px-6">
      <section className="relative flex flex-col items-center overflow-hidden rounded-3xl border border-border bg-dots py-20 text-center sm:py-28">
        <Logo className="mb-6 h-10 w-auto text-foreground" />
        <span className="mb-5 inline-flex items-center gap-2 rounded-full border border-border bg-background px-3 py-1 text-xs font-medium text-muted-foreground shadow-xs">
          <span className="h-1.5 w-1.5 rounded-full bg-brand" />
          Inventario + punto de venta
        </span>
        <h1 className="max-w-2xl text-balance text-4xl font-semibold tracking-tight sm:text-5xl">
          Tu inventario y tus ventas, sin complicaciones
        </h1>
        <p className="mt-4 max-w-xl text-pretty text-base text-muted-foreground">
          Carga productos desde una foto o Excel, registra ventas en segundos y
          mantén el stock siempre al día.
        </p>
        <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
          <Link
            href="/tienda"
            className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-xl bg-primary px-5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Ver catálogo
            <ArrowRight className="h-4 w-4" />
          </Link>
          <SignInButton mode="modal">
            <button className="inline-flex h-11 cursor-pointer items-center rounded-xl border border-border bg-background px-5 text-sm font-medium transition-colors hover:bg-muted">
              Entrar
            </button>
          </SignInButton>
        </div>
      </section>

      <section className="grid gap-4 pb-20 sm:grid-cols-3">
        {features.map(({ icon: Icon, title, desc }) => (
          <div
            key={title}
            className="rounded-xl border border-border bg-background p-5 shadow-card"
          >
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-soft text-brand-foreground">
              <Icon className="h-5 w-5" />
            </span>
            <h3 className="mt-3 text-sm font-semibold">{title}</h3>
            <p className="mt-1 text-sm text-muted-foreground">{desc}</p>
          </div>
        ))}
      </section>
    </div>
  </HeaderPublico>
  </>
  );
}
