import { auth } from "@clerk/nextjs/server";
import { createInsForgeServerClient } from "@/lib/insforge/server";

// Polled, so it's a route handler and not a server action: actions run one at
// a time per page, and a poll every few seconds would queue the till's real ones.
//   ?id=<uuid>  → that request's state (the waiting seller)
//   (no id)     → pending requests (dueños and encargados; empty for anyone else)
export async function GET(request: Request) {
  const { userId } = await auth();
  if (!userId) return new Response("Unauthorized", { status: 401 });
  const db = (await createInsForgeServerClient()).database;
  const id = new URL(request.url).searchParams.get("id");
  const { data, error } = id
    ? await db.rpc("autorizacion_credito_estado", { p_id: id })
    : await db.rpc("autorizaciones_credito_pendientes");
  if (error) return Response.json({ error: error.message }, { status: 500 });
  const filas = (Array.isArray(data) ? data : data ? [data] : []) as unknown[];
  return Response.json(id ? (filas[0] ?? null) : filas, { headers: { "Cache-Control": "no-store" } });
}
