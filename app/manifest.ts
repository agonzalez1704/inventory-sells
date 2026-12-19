import type { MetadataRoute } from "next";
import { MARCA } from "@/lib/marca";

// PWA manifest — required for installable app + iOS home-screen push.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: MARCA.nombre,
    short_name: MARCA.corto,
    description: MARCA.descripcion,
    // /inicio sends each user to their home dashboard, or the register.
    start_url: "/inicio",
    scope: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: MARCA.themeColor,
    // Without an icon it can read, Android leaves a browser shortcut instead of
    // installing the app. PNGs made by scripts/iconos-pwa.mjs.
    icons: [
      { src: `/icono-${MARCA.id}-192.png`, sizes: "192x192", type: "image/png", purpose: "any" },
      { src: `/icono-${MARCA.id}-512.png`, sizes: "512x512", type: "image/png", purpose: "any" },
      { src: `/icono-${MARCA.id}-maskable.png`, sizes: "512x512", type: "image/png", purpose: "maskable" },
      { src: MARCA.icono, sizes: "any", type: "image/svg+xml", purpose: "any" },
    ],
  };
}
