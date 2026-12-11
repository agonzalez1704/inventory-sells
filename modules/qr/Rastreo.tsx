"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { MapPin, MapPinOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { enviarPosicion } from "./actions";

const CADA_MS = 20_000;

type Estado = "pidiendo" | "activo" | "denegado" | "sin_soporte";

/**
 * While the repartidor has something en camino, this screen sends a point
 * every ~20 s and keeps the screen on. A web app cannot read the location in
 * the background: locking the phone or switching apps pauses it, and the
 * screen says so.
 */
export function Rastreo() {
  const router = useRouter();
  const [estado, setEstado] = useState<Estado>("pidiendo");
  const [enviadoAt, setEnviadoAt] = useState<number | null>(null);
  const [, tic] = useState(0);
  const ultima = useRef<GeolocationPosition | null>(null);
  const enviada = useRef<number>(0);
  const watch = useRef<number | null>(null);
  const lock = useRef<WakeLockSentinel | null>(null);

  const mandar = useCallback(async () => {
    const p = ultima.current;
    if (!p || p.timestamp === enviada.current) return;
    enviada.current = p.timestamp;
    const r = await enviarPosicion({
      lat: p.coords.latitude,
      lng: p.coords.longitude,
      precision: p.coords.accuracy,
      velocidad: p.coords.speed,
      rumbo: p.coords.heading,
    });
    if (!r.ok) return;
    if (r.data) setEnviadoAt(Date.now());
    // Nothing en camino any more (delivered, or undone): refresh the list.
    else router.refresh();
  }, [router]);

  const pantalla = useCallback(async () => {
    try {
      if ("wakeLock" in navigator && document.visibilityState === "visible" && !lock.current) {
        lock.current = await navigator.wakeLock.request("screen");
        lock.current.addEventListener("release", () => (lock.current = null));
      }
    } catch {
      // Battery saver or no permission: tracking still works while it is on.
    }
  }, []);

  const empezar = useCallback(() => {
    if (!("geolocation" in navigator)) {
      setEstado("sin_soporte");
      return;
    }
    if (watch.current != null) navigator.geolocation.clearWatch(watch.current);
    setEstado("pidiendo");
    watch.current = navigator.geolocation.watchPosition(
      (p) => {
        const primera = !ultima.current;
        ultima.current = p;
        setEstado("activo");
        if (primera) void mandar();
      },
      (e) => {
        if (e.code === e.PERMISSION_DENIED) setEstado("denegado");
      },
      { enableHighAccuracy: true, maximumAge: 10_000, timeout: 30_000 },
    );
    void pantalla();
  }, [mandar, pantalla]);

  useEffect(() => {
    empezar();
    const intervalo = setInterval(() => {
      void mandar();
      tic((n) => n + 1);
    }, CADA_MS);
    const visible = () => {
      if (document.visibilityState !== "visible") return;
      void pantalla();
      void mandar();
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      clearInterval(intervalo);
      document.removeEventListener("visibilitychange", visible);
      if (watch.current != null) navigator.geolocation.clearWatch(watch.current);
      void lock.current?.release();
    };
  }, [empezar, mandar, pantalla]);

  if (estado === "denegado" || estado === "sin_soporte") {
    return (
      <div className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
        <MapPinOff className="mt-0.5 h-5 w-5 shrink-0" />
        <div className="min-w-0 flex-1 text-sm">
          <p className="font-semibold">La tienda no ve dónde vas</p>
          <p className="mt-0.5">
            {estado === "sin_soporte"
              ? "Este navegador no comparte ubicación."
              : "Permite la ubicación para esta app en los ajustes del teléfono y vuelve a intentar."}
          </p>
        </div>
        {estado === "denegado" && (
          <Button size="sm" variant="secondary" onClick={empezar}>
            Reintentar
          </Button>
        )}
      </div>
    );
  }

  const hace = enviadoAt ? Math.round((Date.now() - enviadoAt) / 1000) : null;
  return (
    <div className="flex items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
      <span className="relative mt-1 flex h-3 w-3 shrink-0">
        <span
          className={cn(
            "absolute inline-flex h-full w-full rounded-full bg-emerald-500 opacity-60",
            estado === "activo" && "animate-ping motion-reduce:animate-none",
          )}
        />
        <span className="relative inline-flex h-3 w-3 rounded-full bg-emerald-600" />
      </span>
      <div className="min-w-0 flex-1 text-sm">
        <p className="flex items-center gap-1.5 font-semibold">
          <MapPin className="h-4 w-4" />
          {estado === "activo" ? "Compartiendo tu ubicación" : "Buscando tu ubicación…"}
          {hace != null && <span className="font-normal opacity-75">· hace {hace < 60 ? `${hace} s` : `${Math.round(hace / 60)} min`}</span>}
        </p>
        <p className="mt-0.5 opacity-80">
          Deja esta pantalla abierta mientras manejas. Si bloqueas el teléfono o cambias de app, se pausa.
        </p>
      </div>
    </div>
  );
}
