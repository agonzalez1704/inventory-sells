import { permisosDe, requirePagePermiso } from "@/lib/auth/profile";
import { listarConversaciones } from "@/modules/agent/bandeja-actions";
import { BandejaView } from "@/modules/agent/BandejaView";


export default async function AsesorPage({ searchParams }: { searchParams: Promise<{ chat?: string }> }) {
  // This page had no guard at all: any signed-in session could read every
  // customer's WhatsApp conversation. Sellers and admins, as agreed.
  const yo = await requirePagePermiso("pos_vender");
  const [inicial, perms, { chat }] = await Promise.all([listarConversaciones(), permisosDe(), searchParams]);

  return <BandejaView yo={yo} inicial={inicial} abrir={chat ?? null} puedeEnsenar={perms.has("admin_total")} />;
}
