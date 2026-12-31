/**
 * Target PostgreSQL schema introspection (read-only queries) so cutover maps ONLY real target columns,
 * validates NOT NULL columns without defaults, PG enum labels, numeric precision, and unique constraints.
 */
import postgres from "postgres";

export async function loadTargetMeta(rawPasswordlessUrl, password) {
  const sql = postgres(rawPasswordlessUrl, { password, max: 1, onnotice: () => {} });
  try {
    const colRows = await sql`
      SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default, numeric_precision, numeric_scale
      FROM information_schema.columns WHERE table_schema = 'public' AND table_name <> '__drizzle_migrations'
      ORDER BY table_name, ordinal_position
    `;
    const enumRows = await sql`
      SELECT t.typname AS enum_name, e.enumlabel AS label
      FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
      JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE n.nspname = 'public'
      ORDER BY t.typname, e.enumsortorder
    `;
    const enumMap = {};
    for (const r of enumRows) (enumMap[r.enum_name] ||= []).push(r.label);

    const uRows = await sql`
      SELECT tc.table_name, tc.constraint_name, kcu.column_name, kcu.ordinal_position
      FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu
        ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
      WHERE tc.table_schema = 'public' AND tc.constraint_type = 'UNIQUE'
      ORDER BY tc.table_name, tc.constraint_name, kcu.ordinal_position
    `;
    const uniqueGroups = {};
    for (const r of uRows) {
      const key = `${r.table_name}::${r.constraint_name}`;
      (uniqueGroups[key] ||= { table: r.table_name, name: r.constraint_name, columns: [] }).columns.push(r.column_name);
    }
    const uniqueByTable = {};
    for (const g of Object.values(uniqueGroups)) (uniqueByTable[g.table] ||= []).push(g.columns);

    const tables = {};
    for (const r of colRows) {
      if (!tables[r.table_name]) tables[r.table_name] = { columns: {}, columnOrder: [], uniqueConstraints: uniqueByTable[r.table_name] || [] };
      const isEnum = r.data_type === "USER-DEFINED" && Array.isArray(enumMap[r.udt_name]);
      tables[r.table_name].columns[r.column_name] = {
        dataType: r.data_type,
        udtName: r.udt_name,
        nullable: r.is_nullable === "YES",
        hasDefault: r.column_default !== null && r.column_default !== undefined,
        numericPrecision: r.numeric_precision ? Number(r.numeric_precision) : null,
        numericScale: r.numeric_scale !== null ? Number(r.numeric_scale) : null,
        isEnum,
        enumLabels: isEnum ? enumMap[r.udt_name] : null,
      };
      tables[r.table_name].columnOrder.push(r.column_name);
    }
    return { tables };
  } finally {
    await sql.end({ timeout: 5 });
  }
}
