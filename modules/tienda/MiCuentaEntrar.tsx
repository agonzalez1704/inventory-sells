"use client";

import { useRouter } from "next/navigation";
import { EntrarCuenta } from "./CuentaCheckout";
import { salirCuenta } from "./cuenta-actions";

/** The WhatsApp login, standing alone on "Mi cuenta": once in, the page reloads as them. */
export function EntrarMiCuenta() {
  const router = useRouter();
  return <EntrarCuenta onListo={() => router.refresh()} pie="Entra con el WhatsApp que tienes registrado en la refaccionaria." />;
}

export function SalirMiCuenta() {
  const router = useRouter();
  return (
    <button
      type="button"
      onClick={async () => {
        await salirCuenta();
        router.refresh();
      }}
      className="h-10 cursor-pointer text-[13px] font-medium text-muted-foreground underline"
    >
      Salir
    </button>
  );
}
