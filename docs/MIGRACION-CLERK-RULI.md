# Ruli: pasar de Clerk development a Clerk production

Ejecutado el 2026-12-07: Ruli ya usa Clerk producción. Este documento queda como registro y para la reversa.

## Por qué

refaccionariaruli.com usa la instancia **development** de Clerk (app "Refaccionaria Ruli", `pk_test`).
La de producción (`pk_live`, dominio refaccionariaruli.com) ya existe, con DNS, SSL y correo
verificados, pero solo tiene la cuenta del dueño de la app y nadie la usa.

En development:
- las invitaciones salen de un remitente genérico de Clerk y caen en Spam;
- el máximo es 100 usuarios;
- aparece el aviso "Development mode";
- Clerk no garantiza esa instancia para producción.

## El problema: los IDs

Clerk asigna un ID nuevo (`user_…`) a cada usuario en la otra instancia y no deja elegirlo.
La base guarda el ID de Clerk en estas columnas (filas que hoy tienen un ID):

| Tabla.columna | Filas |
|---|---|
| products.created_by | 84,825 |
| inventory_movements.created_by | 51,707 |
| import_batches.created_by | 450 |
| push_subscriptions.user_id | 7 |
| profiles.id | 6 |
| user_invites.invited_by | 6 |
| sales.sold_by | 6 |
| cotizaciones.created_by / vendedor_id | 3 / 3 |
| caja_auditoria.quien | 3 |
| inventories.created_by | 2 |
| sale_pagos.created_by | 2 |
| customers.created_by | 2 |
| proveedores.created_by | 1 |

Además, `profile_sucursales.profile_id` y `checkins.profile_id` tienen llave foránea a profiles. No
tienen ON UPDATE CASCADE, así que cambian en el mismo paso. Las demás columnas `created_by`,
`vendedor_id` y `user_id` existen pero hoy están vacías. El script las recorre todas de todos modos.

Si solo se cambian las llaves en Vercel, cada persona entra como usuario nuevo, sin rol ni historial,
y los permisos (RLS con `requesting_user_id()`) la tratan como desconocida.

## Usuarios en development (7)

| Persona | Rol | Entra con | Nota |
|---|---|---|---|
| Antonio (dev) | dueño | Google | En prod ya existe su cuenta: se reutiliza, no se crea |
| Rau Lira | dueño | Google + contraseña | |
| Leo | dueño | Google | |
| Leo, cuenta "+vendedor" | vendedor | contraseña | Cuenta de prueba con 4 ventas: se migra para no perder las ventas |
| Raul Lira | vendedor | Google | |
| RAUL LIRA | vendedor | Google | |
| ruli.refacciones | (sin perfil) | Google | Entró en agosto y nunca tuvo perfil; se migra igual |

Las contraseñas no se pueden copiar de development. Quien entra con Google no nota nada. Quien usa
contraseña entra con código por correo (ya está activo) o crea una contraseña nueva.

## Plan

### Antes (sin afectar a nadie)

1. **Supabase acepta los tokens de producción.** En Supabase (proyecto Ruli) → Authentication →
   Third-party auth, agregar el dominio de Clerk producción `clerk.refaccionariaruli.com`, sin quitar
   el de development.
2. **Clerk producción manda `role: authenticated`.** Clerk producción → Integrations → Supabase:
   activarlo, igual que en development.
3. **Google en producción.** Ya está activo con credenciales propias. Verificar que el cliente OAuth
   de Google tenga el redirect de `clerk.refaccionariaruli.com`, haciendo una prueba de inicio de sesión.
4. **Script** `scripts/migrar-clerk-ruli.mts` (listo):
   - `usuarios mapa.json [--crear]` lee los usuarios de development y crea cada uno en producción
     con su correo verificado, nombre, `external_id` = ID viejo y `public_metadata`, sin contraseña.
     Reutiliza a quien ya exista en producción con el mismo correo (tu cuenta) y escribe el mapa
     ID viejo → ID nuevo. Sin `--crear` solo muestra lo que haría. Rechaza las llaves si vienen
     al revés.
   - `sql mapa.json [--commit|--reversa]` genera el SQL: una transacción con los triggers apagados
     (`session_replication_role = replica`, que el usuario de la base sí puede usar). Sin eso, la
     auditoría de caja registraría cambios falsos y se recalcularían las equivalencias de 84k
     productos. Reescribe toda columna de texto de `public` que sea igual a un ID viejo. Al final
     aborta sin guardar nada si queda un ID viejo en cualquier columna, incluso dentro de texto o
     jsonb. Espera filas ocupadas máximo 5 s y luego falla, en vez de congelar el POS.
   - **Ensayado el 2026-12-07** en una copia local de la base (73 tablas, mismos conteos), con IDs
     falsos:
     - cambia 137,023 filas en 14 columnas, igual que el conteo de producción;
     - no queda ningún ID viejo;
     - ida y vuelta (`--reversa`) deja la copia idéntica byte por byte;
     - con un ID viejo dentro de un texto, aborta y no guarda nada;
     - si dos usuarios irían al mismo ID nuevo, se niega.
   - No ensayado: la parte de Clerk. Necesita las llaves secretas de las dos instancias; se ensaya
     sin `--crear` justo antes del cambio.

### El cambio (noche, con la tienda cerrada; unos 20 minutos)

5. `usuarios mapa.json` sin `--crear` (revisar), luego con `--crear`. Reversible: si algo falla, se borran en Clerk.
6. Respaldo de las tablas afectadas.
7. `sql mapa.json --commit > ids.sql` y `psql "$URL" -f ids.sql`. El script mismo verifica que no quede ningún ID viejo.
8. En Vercel (proyecto refaccionaria-ruli, producción): `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` = `pk_live…`
   y `CLERK_SECRET_KEY` = `sk_live…`. Redeploy **sin caché**: la publishable entra al build (misma
   trampa que el cutover de Conekta en Blade).
9. Probar: tu sesión con Google → perfil dueño, ventas visibles, POS, cotizaciones; una cuenta de
   vendedor; invitar un correo de prueba y confirmar que llega a la bandeja principal.

### Después

10. Todos inician sesión de nuevo, una vez (las sesiones de development no sirven en producción).
11. Volver a invitar a quien tenga invitación pendiente (la vendedora invitada el 7 de diciembre) desde la app: ahora sale de Clerk
    producción.
12. Al día siguiente, quitar el dominio de development de Supabase.

## Cómo regresar si algo sale mal

- Antes del paso 8 nada cambia para los usuarios.
- Después: regresar las llaves `pk_test`/`sk_test` en Vercel, redeploy, y correr el SQL inverso (el mismo
  mapa al revés). Se pierde solo lo que se haya escrito con IDs nuevos entre el cambio y la reversa;
  el SQL inverso lo cubre si se corre sobre las mismas columnas.

## Qué no cambia

- Fiable: su Clerk es otro y no se toca.
- Datos de negocio, inventario, precios: solo cambian las columnas de "quién lo hizo".
