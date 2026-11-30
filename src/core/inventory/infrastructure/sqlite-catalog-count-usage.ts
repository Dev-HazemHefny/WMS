import type Database from "better-sqlite3";
import type { CatalogCountUsage } from "../../catalog/public";

export function createSqliteCatalogCountUsage(db: Database.Database): CatalogCountUsage {
  const active = "c.state IN ('draft','review')";
  const items = `SELECT e.item FROM count_expected e JOIN count_sessions c ON c.id=e.document WHERE ${active}
    UNION SELECT l.item FROM count_lines l JOIN count_sessions c ON c.id=l.document WHERE ${active}`;
  const owners = `FROM stock_items s LEFT JOIN product_variants v ON s.variant_id=v.id
    JOIN products p ON p.id=coalesce(s.product_id,v.product_id)
    WHERE s.id IN (${items})`;
  const packages = `FROM count_lines l JOIN count_sessions c ON c.id=l.document WHERE ${active}`;
  const queries = {
    product: `SELECT 1 ${owners} AND p.id=@id LIMIT 1`,
    variant: `SELECT 1 ${owners} AND s.variant_id=@id LIMIT 1`,
    packaging: `SELECT 1 ${packages} AND l.packaging=@id LIMIT 1`,
    unit: `SELECT 1 ${owners} AND coalesce(v.base_unit_id,p.base_unit_id)=@id
      UNION ALL SELECT 1 ${packages} AND l.packaging IN (
        SELECT id FROM product_packaging_units WHERE unit_id=@id
        UNION ALL SELECT id FROM product_variant_packaging_units WHERE unit_id=@id
      ) LIMIT 1`,
  };
  return {
    hasActiveCountUsage: (kind, id) => Boolean(db.prepare(queries[kind]).get({ id })),
  };
}
