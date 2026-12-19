"use server";

import { auth } from "@clerk/nextjs/server";
import { getProfile } from "@/lib/auth/profile";
import { insforgeAdmin } from "@/lib/insforge/admin";
import { createInsForgeServerClient } from "@/lib/insforge/server";
import { pushToUsers } from "@/lib/push";
import { MARCA } from "@/lib/marca";

export type WebPushSub = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};


// Store this device's push subscription. Any signed-in staff member — sellers
// receive quote assignments + unassigned broadcasts, not only admins. RLS pins
// the row to their own user_id.
export async function subscribeToPush(
  sub: WebPushSub,
  userAgent: string | null,
): Promise<void> {
  const { userId } = await auth();
  if (!userId) throw new Error("No autenticado");
  if (!sub?.endpoint || !sub.keys?.p256dh || !sub.keys?.auth)
    throw new Error("Suscripción inválida");

  const insforge = await createInsForgeServerClient();
  // Replace any prior row for this endpoint. As admin: on a shared device the
  // row may be a coworker's, and RLS would skip it silently — their
  // notifications would keep landing here and the insert below would collide.
  await insforgeAdmin.database
    .from("push_subscriptions")
    .delete()
    .eq("endpoint", sub.endpoint);
  const { error } = await insforge.database.from("push_subscriptions").insert([
    {
      endpoint: sub.endpoint,
      p256dh: sub.keys.p256dh,
      auth: sub.keys.auth,
      user_agent: userAgent?.slice(0, 300) ?? null,
    },
  ]);
  if (error) throw new Error(error.message ?? "No se pudo suscribir");
}

export async function unsubscribeFromPush(endpoint: string): Promise<void> {
  const { userId } = await auth();
  if (!userId) throw new Error("No autenticado");

  const insforge = await createInsForgeServerClient();
  const { error } = await insforge.database
    .from("push_subscriptions")
    .delete()
    .eq("endpoint", endpoint);
  if (error) throw new Error(error.message ?? "No se pudo cancelar");
}

// Send a test push to THIS user's own devices to confirm delivery.
export async function sendTestPush(): Promise<void> {
  const { userId } = await auth();
  if (!userId) throw new Error("No autenticado");

  await pushToUsers([userId], {
    title: `Prueba · ${MARCA.nombre}`,
    body: "Si ves esto, las notificaciones funcionan ✓",
    url: "/ventas",
  });
}


