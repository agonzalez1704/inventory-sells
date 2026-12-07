// Ruli: move every staff account from the Clerk development instance to the
// production one, then rewrite the old Clerk user ids stored in the database.
// Plan and checklist: docs/MIGRACION-CLERK-RULI.md.
//
//   1. Users (Clerk). Dry run unless --crear:
//        CLERK_DEV_SECRET_KEY=sk_test_… CLERK_PROD_SECRET_KEY=sk_live_… \
//          node scripts/migrar-clerk-ruli.mts usuarios mapa.json [--crear]
//      Writes mapa.json: [{ viejo, nuevo, email }]. Users already in production
//      (same email) are reused, never duplicated. Running it twice is safe.
//
//   2. Ids (database). Prints the SQL; it ends in ROLLBACK unless --commit:
//        node scripts/migrar-clerk-ruli.mts sql mapa.json [--commit] > ids.sql
//        psql "$DB_URL" -v ON_ERROR_STOP=1 -f ids.sql
//      One transaction, triggers off (a pure id rewrite must not write cash
//      audit rows or recompute 84k products' equivalencias). Every text column
//      of every public table is rewritten where it equals an old id, and the
//      run aborts if an old id survives anywhere afterwards, even inside jsonb.
//
//   Reverse: `sql mapa.json --reversa` swaps viejo and nuevo.

import { readFileSync, writeFileSync } from "node:fs";

type Fila = { viejo: string; nuevo: string; email: string };
type UsuarioClerk = {
  id: string;
  first_name: string | null;
  last_name: string | null;
  primary_email_address_id: string | null;
  email_addresses: { id: string; email_address: string }[];
  public_metadata: Record<string, unknown>;
};

const [cmd, archivo, ...flags] = process.argv.slice(2);
const tiene = (f: string) => flags.includes(f);

async function clerk<T>(llave: string, ruta: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`https://api.clerk.com/v1${ruta}`, {
    ...init,
    headers: { Authorization: `Bearer ${llave}`, "Content-Type": "application/json" },
  });
  const cuerpo = await r.text();
  if (!r.ok) throw new Error(`Clerk ${init?.method ?? "GET"} ${ruta}: ${r.status} ${cuerpo.slice(0, 300)}`);
  return JSON.parse(cuerpo) as T;
}

const correo = (u: UsuarioClerk) =>
  (u.email_addresses.find((e) => e.id === u.primary_email_address_id) ?? u.email_addresses[0])?.email_address
    .trim()
    .toLowerCase();

async function usuarios() {
  const dev = process.env.CLERK_DEV_SECRET_KEY ?? "";
  const prod = process.env.CLERK_PROD_SECRET_KEY ?? process.env.CLERK_RULI_SECRET_KEY ?? "";
  // Without the development key, the users can come from a JSON export (--origen=archivo.json).
  const archivoOrigen = flags.find((f) => f.startsWith("--origen="))?.slice("--origen=".length);
  // Swapped keys would copy production into development: refuse.
  if ((!archivoOrigen && !dev.startsWith("sk_test_")) || !prod.startsWith("sk_live_"))
    throw new Error("Falta CLERK_DEV_SECRET_KEY (sk_test_…) o --origen=, y CLERK_PROD_SECRET_KEY (sk_live_…)");
  const crear = tiene("--crear");

  const origen = archivoOrigen
    ? (JSON.parse(readFileSync(archivoOrigen, "utf8")) as UsuarioClerk[])
    : await clerk<UsuarioClerk[]>(dev, "/users?limit=500&order_by=created_at");
  const mapa: Fila[] = [];
  for (const u of origen) {
    const email = correo(u);
    if (!email) throw new Error(`${u.id} no tiene correo`);
    const [ya] = await clerk<UsuarioClerk[]>(prod, `/users?email_address=${encodeURIComponent(email)}`);
    let nuevo = ya?.id ?? "";
    if (!ya && crear) {
      const hecho = await clerk<UsuarioClerk>(prod, "/users", {
        method: "POST",
        body: JSON.stringify({
          email_address: [email],
          first_name: u.first_name?.trim() || undefined,
          last_name: u.last_name?.trim() || undefined,
          // Where this account came from, for support and for the reverse run.
          external_id: u.id,
          public_metadata: u.public_metadata,
          // Passwords can't be exported; they sign in with Google or an email code.
          skip_password_requirement: true,
        }),
      });
      nuevo = hecho.id;
    }
    console.log(`${email.padEnd(40)} ${u.id} → ${nuevo || (ya ? "?" : "(se crearía)")}${ya ? " (ya existía)" : ""}`);
    mapa.push({ viejo: u.id, nuevo, email });
  }
  if (!crear) return console.log("\nEnsayo: no se creó nada. Repite con --crear.");
  if (mapa.some((m) => !m.nuevo)) throw new Error("Quedaron usuarios sin crear");
  writeFileSync(archivo, JSON.stringify(mapa, null, 2));
  console.log(`\n${mapa.length} usuarios. Mapa en ${archivo}`);
}

const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** The id rewrite, as one psql script. Pure, so the rehearsal runs the same text. */
function sqlDeIds(mapa: Fila[], { commit = false, reversa = false } = {}): string {
  const pares = mapa.map((m) => (reversa ? [m.nuevo, m.viejo] : [m.viejo, m.nuevo]));
  for (const [v, n] of pares) if (!/^user_\w+$/.test(v) || !/^user_\w+$/.test(n)) throw new Error(`id inválido: ${v} → ${n}`);
  if (new Set(pares.map((p) => p[1])).size !== pares.length) throw new Error("Dos usuarios irían al mismo id nuevo");
  return `-- Clerk development → production: rewrite user ids. Generated by scripts/migrar-clerk-ruli.mts.
\\set ON_ERROR_STOP 1
BEGIN;
-- Wait for a busy row at most this long, then fail instead of freezing the POS.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '10min';
-- Triggers off, foreign keys included: every referencing column is rewritten too.
SET LOCAL session_replication_role = replica;

CREATE TEMP TABLE mapa (viejo text PRIMARY KEY, nuevo text NOT NULL UNIQUE) ON COMMIT DROP;
INSERT INTO mapa VALUES
${pares.map(([v, n]) => `  (${lit(v)}, ${lit(n)})`).join(",\n")};

DO $migrar$
DECLARE c record; n bigint; total bigint := 0;
BEGIN
  FOR c IN
    SELECT col.table_name AS t, col.column_name AS k
    FROM information_schema.columns col
    JOIN information_schema.tables tab USING (table_schema, table_name)
    WHERE col.table_schema = 'public' AND tab.table_type = 'BASE TABLE'
      AND col.data_type IN ('text', 'character varying')
      AND col.is_generated = 'NEVER' -- generated columns follow their source column
    ORDER BY 1, 2
  LOOP
    EXECUTE format('UPDATE public.%I x SET %I = m.nuevo FROM mapa m WHERE x.%I = m.viejo', c.t, c.k, c.k);
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n > 0 THEN
      RAISE NOTICE '%.%: %', c.t, c.k, n;
      total := total + n;
    END IF;
  END LOOP;
  RAISE NOTICE 'Total de filas: %', total;

  -- Nothing may still name an old id: not as a whole value, not inside text or jsonb.
  FOR c IN
    SELECT col.table_name AS t, col.column_name AS k
    FROM information_schema.columns col
    JOIN information_schema.tables tab USING (table_schema, table_name)
    WHERE col.table_schema = 'public' AND tab.table_type = 'BASE TABLE'
      AND col.data_type IN ('text', 'character varying', 'jsonb', 'json', 'ARRAY')
  LOOP
    EXECUTE format('SELECT count(*) FROM public.%I x WHERE EXISTS (SELECT 1 FROM mapa m WHERE strpos(x.%I::text, m.viejo) > 0)', c.t, c.k)
      INTO n;
    IF n > 0 THEN
      RAISE EXCEPTION 'Quedan ids viejos en %.% (% filas): nada se guardó', c.t, c.k, n;
    END IF;
  END LOOP;
  RAISE NOTICE 'Verificado: ningún id viejo queda en public';
END
$migrar$;

${commit ? "COMMIT;" : "-- Ensayo: nada se guarda. Genera con --commit para aplicarlo.\nROLLBACK;"}
`;
}

if (cmd === "usuarios" && archivo) await usuarios();
else if (cmd === "sql" && archivo) {
  const mapa = JSON.parse(readFileSync(archivo, "utf8")) as Fila[];
  process.stdout.write(sqlDeIds(mapa, { commit: tiene("--commit"), reversa: tiene("--reversa") }));
} else {
  console.error("Uso: migrar-clerk-ruli.mts usuarios mapa.json [--crear] | sql mapa.json [--commit|--reversa]");
  process.exit(1);
}
