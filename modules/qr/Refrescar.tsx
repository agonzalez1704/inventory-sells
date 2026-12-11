"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** Re-reads the server page every few seconds while it is visible. */
export function Refrescar({ cadaSeg }: { cadaSeg: number }) {
  const router = useRouter();
  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, cadaSeg * 1000);
    return () => clearInterval(id);
  }, [router, cadaSeg]);
  return null;
}
