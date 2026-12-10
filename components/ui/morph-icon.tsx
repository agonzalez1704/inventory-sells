"use client";

// Icons that turn into each other instead of swapping (morphicons). Same 24×24
// stroke geometry as lucide, so they sit next to lucide icons unnoticed.
export { MorphIcon, type MorphHandle } from "morphicons/react";

export const ICONO = {
  qr: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2M14 18v2h2M18 14h2v2M20 20h-2",
  scan: "M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 12h10",
  loader: "M21 12a9 9 0 1 1-6.219-8.56",
  checks: "M18 6 7 17l-5-5M22 10l-7.5 7.5L13 16",
  phone:
    "M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384",
  check: "M20 6 9 17l-5-5",
} as const;
