// Permission catalog — client-safe (pure data, no server imports), so the role
// editor UI and server guards share one source of truth.
//
// Permission KEYS are code-defined: each one gates a real capability the app
// checks. An admin composes roles out of these; they can't invent a key the code
// doesn't honor. Adding a capability means adding a key here AND the check that
// reads it.

import { MARCA } from "./marca";

export const PERMISOS = [
  "admin_total",
  "pos_vender",
  "cotizar",
  "cotizaciones_ver_todas",
  "cotizaciones_reasignar",
  "autorizar",
  "cotizaciones_convertir",
  "surtir",
  "repartir",
  "abastecer",
  "inventario_ver",
  "inventario_gestionar",
  "precios_gestionar",
  "costos_ver",
  "ventas_ver",
  "corte_ver",
  "caja_movimientos",
  "caja_cuadre",
  "facturar",
  "devoluciones",
  "garantias_aprobar",
  "credito_autorizar",
  "cobros_bancos",
  "usuarios_gestionar",
] as const;

export type Permiso = (typeof PERMISOS)[number];

// Grouped, labelled catalog for the role editor.
export const CATALOGO_PERMISOS: {
  grupo: string;
  permisos: { key: Permiso; label: string; desc: string }[];
}[] = [
  {
    grupo: "Ventas y cotización",
    permisos: [
      { key: "pos_vender", label: "Vender en el POS", desc: "Registrar ventas y cobrar en mostrador." },
      { key: "cotizar", label: "Cotizar", desc: "Crear cotizaciones." },
      { key: "cotizaciones_ver_todas", label: "Ver todas las cotizaciones", desc: "No solo las asignadas a él." },
      { key: "cotizaciones_reasignar", label: "Reasignar cotizaciones", desc: "Pasar una cotización a otro vendedor." },
      { key: "autorizar", label: "Autorizar cotización", desc: "Marcar una cotización como aceptada por el cliente." },
      { key: "cotizaciones_convertir", label: "Marcar la venta", desc: "Convertir una cotización autorizada en venta. Requiere un rol de mayor nivel." },
    ],
  },
  {
    grupo: "Surtido e inventario",
    permisos: [
      { key: "surtir", label: "Surtir", desc: "Preparar y marcar pedidos surtidos, incluido parcial." },
      { key: "repartir", label: "Repartir", desc: "Escanea el QR del ticket para llevarse una entrega a domicilio y marcarla entregada." },
      { key: "abastecer", label: "Comprar y abastecer", desc: "Compras, proveedores y requisiciones." },
      { key: "inventario_ver", label: "Ver inventario", desc: "Consultar existencias." },
      { key: "inventario_gestionar", label: "Gestionar inventario", desc: "Importar, ajustar y editar el catálogo." },
    ],
  },
  {
    grupo: "Precios y finanzas",
    permisos: [
      { key: "precios_gestionar", label: "Gestionar precios", desc: "Listas de precio y precios base." },
      { key: "costos_ver", label: "Ver costos y márgenes", desc: "Información sensible de rentabilidad." },
      { key: "ventas_ver", label: "Ver ventas anuales", desc: "Columna de rotación en Inventario: cuántas piezas se vendieron en el año." },
      { key: "corte_ver", label: "Ver corte y reportes", desc: "Corte de caja y reportes financieros." },
      { key: "caja_movimientos", label: "Registrar gastos e ingresos", desc: "Capturar gastos e ingresos extra de caja, sin ver el corte ni los reportes." },
      { key: "caja_cuadre", label: "Cuadrar la caja", desc: "Cuadre del día: ver cuánto debería haber, contar, cerrar el día y revisar diferencias. Sin ver el corte ni los reportes." },
      { key: "facturar", label: "Facturar", desc: "Emitir CFDI." },
      { key: "devoluciones", label: "Devoluciones y anulaciones", desc: "Devolver productos y anular ventas." },
      { key: "credito_autorizar", label: "Autorizar crédito", desc: "Aceptar o rechazar notas que pasan el límite del cliente, liberar crédito, y cambiar límites, plazos y deudas de inicio. Ve el historial de crédito." },
      { key: "garantias_aprobar", label: "Aprobar garantías", desc: "Decidir qué se le da al cliente. Quien reporta la garantía no la aprueba." },
      ...(MARCA.id === "ruli"
        ? [{ key: "cobros_bancos" as const, label: "Confirmar transferencias y tarjeta", desc: "Revisa los estados de cuenta y confirma los cobros del repartidor que entraron por transferencia o tarjeta. El efectivo lo confirma quien cuadra la caja." }]
        : []),
    ],
  },
  {
    grupo: "Administración",
    permisos: [
      { key: "usuarios_gestionar", label: "Gestionar usuarios y roles", desc: "Crear roles, asignar permisos, administrar usuarios." },
      { key: "admin_total", label: "Control total (admin)", desc: "Acceso completo. Equivale a administrador." },
    ],
  },
];

export const LABEL_PERMISO: Record<Permiso, string> = Object.fromEntries(
  CATALOGO_PERMISOS.flatMap((g) => g.permisos.map((p) => [p.key, p.label])),
) as Record<Permiso, string>;

/** Who may see and capture physical counts. Ruli keeps them away from sellers. */
export const PERMISO_CONTEOS: Permiso = MARCA.id === "ruli" ? "inventario_gestionar" : "inventario_ver";
