import { auth } from "@clerk/nextjs/server";
import { getProfile } from "@/lib/auth/profile";
import { getNegocioInfo, getAsesoresRaw, getValorBase, getTiendaInfo, getAgenteActivo } from "@/modules/config/lib";
import { fiadoExigeCliente, posClickAbreDetalle, comprobanteObligatorio, piezaFueraActiva, creditoBloqueaVencidas } from "@/modules/config/negocio";
import { ConfigView } from "@/modules/config/ConfigView";
import { Card } from "@/components/ui/card";
import { insforgeAdmin } from "@/lib/insforge/admin";
import { listarEquipos, listarSucursales } from "@/modules/sucursales/actions";
import { SucursalesConfig } from "@/modules/sucursales/SucursalesConfig";
import { listarCuentasAdmin } from "@/modules/config/cuentas";
import { CuentasNegocio } from "@/modules/config/CuentasNegocio";
import { listarTerminales } from "@/modules/config/terminales";
import { TerminalesConfig } from "@/modules/config/TerminalesConfig";
import { Plane } from "lucide-react";
import { PushToggle } from "@/components/push-toggle";
import { NotifRoles } from "@/modules/notifications/NotifRoles";
import { notificacionesPorRol } from "@/modules/notifications/rol-actions";

import { Bell, ScanBarcode } from "lucide-react";
import { getPermisos } from "@/lib/auth/profile";
import { getPrecioBasePos } from "@/modules/sales/pos-prefs";
import { PosPrefs } from "@/modules/sales/PosPrefs";
import { PosModoClick } from "@/modules/config/PosModoClick";
import { ComprobanteToggle } from "@/modules/config/ComprobanteToggle";
import { VencidasToggle } from "@/modules/config/VencidasToggle";
import { PiezaFueraToggle } from "@/modules/config/PiezaFueraToggle";
import { AgenteToggle } from "@/modules/config/AgenteToggle";
import { hayVehiculos } from "@/modules/vehiculos/actions";
import { VersionesConfig } from "@/modules/vehiculos/VersionesConfig";
import { MARCA } from "@/lib/marca";
import { cargarReglas, piezasConFijo } from "@/modules/precios/actions";
import { PreciosTipoConfig } from "@/modules/precios/PreciosTipoConfig";

export default async function ConfiguracionPage() {
  const { userId } = await auth();
  const profile = userId ? await getProfile(userId) : null;
  const isAdmin = profile?.role === "admin";
  // The register's cost view answers to costos_ver, like the cost column and
  // the inventory valuation. Whoever cannot see costs is not offered a switch
  // that only has one legal position.
  const perms = userId ? await getPermisos(userId) : null;
  const puedeGestionarUsuarios = Boolean(
    perms && (perms.has("admin_total") || perms.has("usuarios_gestionar")),
  );
  const verCostos = Boolean(
    perms && (perms.has("admin_total") || perms.has("costos_ver")),
  );
  const [info, asesores, valorBase, tienda, fiadoExige, posDetalle, comprobanteOblig, notifRoles, precioBasePos, piezaFuera, bloqueaVencidas, agenteActivo] = await Promise.all([
    getNegocioInfo(),
    getAsesoresRaw(),
    getValorBase(),
    getTiendaInfo(),
    fiadoExigeCliente(),
    posClickAbreDetalle(),
    comprobanteObligatorio(),
    puedeGestionarUsuarios ? notificacionesPorRol() : null,
    getPrecioBasePos(),
    piezaFueraActiva(),
    creditoBloqueaVencidas(),
    getAgenteActivo(),
  ]);

  // AliExpress connection status + authorize link. Only offered when the app
  // credentials exist in env (Fiable) and the viewer is an admin.
  const aliKey = process.env.ALIEXPRESS_APP_KEY;
  let aliConectado = false;
  if (isAdmin && aliKey) {
    const { data } = await insforgeAdmin.database
      .from("config_negocio")
      .select("aliexpress_token, aliexpress_expira")
      .eq("id", 1)
      .maybeSingle();
    const c = data as { aliexpress_token: string | null; aliexpress_expira: string | null } | null;
    aliConectado = Boolean(
      c?.aliexpress_token && c.aliexpress_expira && new Date(c.aliexpress_expira) > new Date(),
    );
  }
  const [sucursales, equipos] = isAdmin ? await Promise.all([listarSucursales(), listarEquipos()]) : [[], []];
  const [cuentas, terminales] = isAdmin ? await Promise.all([listarCuentasAdmin(), listarTerminales()]) : [[], []];
  // Naming generations only makes sense where the catalog is sold by car.
  const conVehiculos = isAdmin ? await hayVehiculos() : false;
  // Prices by customer type: Ruli only until Fiable's database gets the tables.
  const precios = isAdmin && MARCA.id === "ruli" ? await cargarPrecios() : null;
  const aliAuthUrl = aliKey
    ? `https://api-sg.aliexpress.com/oauth/authorize?response_type=code&client_id=${aliKey}&redirect_uri=${encodeURIComponent("https://fiable.vercel.app/api/aliexpress/callback")}&force_auth=true`
    : null;

  return (
    <div className="space-y-6">
      <ConfigView
        info={info}
        asesores={asesores}
        valorBase={valorBase}
        tienda={tienda}
        fiadoExige={fiadoExige}
        isAdmin={isAdmin}
      />

      {isAdmin && <SucursalesConfig sucursales={sucursales} equipos={equipos} />}

      {isAdmin && <CuentasNegocio cuentas={cuentas} isAdmin={isAdmin} />}

      {isAdmin && <TerminalesConfig terminales={terminales} cuentas={cuentas} />}

      {precios && <PreciosTipoConfig {...precios} />}

      {conVehiculos && <VersionesConfig />}

      {isAdmin && aliAuthUrl && (
        <Card className="p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-soft text-brand-foreground">
                <Plane className="h-5 w-5" />
              </span>
              <div>
                <h2 className="text-sm font-semibold">AliExpress (dropshipping)</h2>
                <p className="text-xs text-muted-foreground">
                  {aliConectado
                    ? "Cuenta conectada — lista para la compra automática cuando AliExpress autorice el API."
                    : "Autoriza la app para que el sistema pueda comprar por ti cuando el API esté aprobado."}
                </p>
              </div>
            </div>
            <a
              href={aliAuthUrl}
              className="inline-flex h-9 items-center rounded-lg border border-border px-3 text-sm font-medium transition-colors hover:border-ring/40"
            >
              {aliConectado ? "Reconectar" : "Conectar AliExpress"}
            </a>
          </div>
        </Card>
      )}

      {/* One POS card, two scopes, each labeled: the shop-wide behavior an
          admin sets for everyone, and the personal display preference. Two
          cards both named "Punto de venta" was the confusion reported. */}
      {(verCostos || isAdmin) && (
        <Card className="p-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-soft text-brand-foreground">
              <ScanBarcode className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-sm font-semibold">Punto de venta</h2>
            </div>
          </div>
          {isAdmin && (
            <div className="mt-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Del negocio · afecta a todos
              </p>
              <p className="mb-2 mt-0.5 text-xs text-muted-foreground">
                Qué hace un clic sobre un producto. Se guarda al elegir.
              </p>
              <PosModoClick inicial={posDetalle} />
              <p className="mb-2 mt-4 text-xs text-muted-foreground">
                Comprobante en pagos por transferencia (referencia o captura).
              </p>
              <ComprobanteToggle inicial={comprobanteOblig} />
              <p className="mb-2 mt-4 text-xs text-muted-foreground">
                Crédito con notas vencidas (más días que el plazo del cliente).
              </p>
              <VencidasToggle inicial={bloqueaVencidas} />
              <p className="mb-2 mt-4 text-xs text-muted-foreground">
                Piezas de fuera: comprar al vecino con efectivo del cajón desde el POS.
              </p>
              <PiezaFueraToggle inicial={piezaFuera} />
              <p className="mb-2 mt-4 text-xs text-muted-foreground">
                Asistente de WhatsApp: apágalo si está contestando mal; la bandeja sigue recibiendo.
              </p>
              <AgenteToggle inicial={agenteActivo} />
            </div>
          )}
          {verCostos && (
            <div className="mt-4 border-t border-border pt-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Tuyo · no cambia lo que ven los demás
              </p>
              <div className="mt-2">
                <PosPrefs inicial={precioBasePos} />
              </div>
            </div>
          )}
        </Card>
      )}

      {/* Everyone, not just admins. Which events reach you is decided by your
          role now, so a seller whose role gets warranty alerts still has to be
          able to turn push on for their own phone. */}
      <Card className="p-4">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-soft text-brand-foreground">
            <Bell className="h-5 w-5" />
          </span>
          <div>
            <h2 className="text-sm font-semibold">Notificaciones en este teléfono</h2>
            <p className="text-xs text-muted-foreground">
              Actívalas en cada dispositivo donde quieras recibirlas. Qué avisos
              te llegan depende de tu rol.
            </p>
          </div>
        </div>
        <div className="mt-3">
          <PushToggle />
        </div>
      </Card>

      {/* Deciding who hears what is managing staff, so it rides the permission
          that already means exactly that. */}
      {puedeGestionarUsuarios && notifRoles && (
        <Card className="p-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-soft text-brand-foreground">
              <Bell className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-sm font-semibold">Avisos por rol</h2>
              <p className="text-xs text-muted-foreground">
                Qué eventos recibe cada rol. Cambia con el puesto, no con la
                persona.
              </p>
            </div>
          </div>
          <div className="mt-3">
            <NotifRoles inicial={notifRoles} />
          </div>
        </Card>
      )}
    </div>
  );
}

async function cargarPrecios() {
  const reglas = await cargarReglas();
  const ids = [...new Set(Object.keys(reglas.fijos).map((k) => k.split(":")[0]))];
  const [piezas, { data }] = await Promise.all([
    piezasConFijo(ids),
    insforgeAdmin.database.from("customers").select("tipo").eq("is_active", true).eq("is_system", false),
  ]);
  const clientesPorTipo: Record<string, number> = {};
  for (const c of (data ?? []) as { tipo: string }[]) clientesPorTipo[c.tipo] = (clientesPorTipo[c.tipo] ?? 0) + 1;
  return { reglas, piezas, clientesPorTipo };
}
