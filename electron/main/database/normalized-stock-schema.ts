const inputs = `
 item TEXT NOT NULL REFERENCES stock_items ON DELETE RESTRICT,
 source TEXT REFERENCES locations,
 unresolved_source TEXT,
 destination TEXT REFERENCES locations,
 unresolved_destination TEXT,
 quantity TEXT NOT NULL,
 packaging TEXT,
 input_adjustment TEXT CHECK(input_adjustment IN ('INCREASE','DECREASE')),`;

const locationChecks = `
 CHECK(source IS NULL OR unresolved_source IS NULL),
 CHECK(destination IS NULL OR unresolved_destination IS NULL)`;

export const prepareNormalizedStock = `
DROP TRIGGER lock_products_base;
DROP TRIGGER lock_product_variants_base;
DROP TRIGGER draft_items;
DROP TRIGGER edited_items;
DROP TRIGGER add_movement;
DROP TRIGGER retain_document;
DROP TRIGGER immutable_movement;
DROP TRIGGER retain_movement;
DROP TRIGGER immutable_document;
DROP INDEX movements_history;

ALTER TABLE documents RENAME TO legacy_documents;
ALTER TABLE movements RENAME TO legacy_movements;
ALTER TABLE receipts RENAME TO legacy_receipts;
ALTER TABLE count_locks RENAME TO legacy_count_locks;
ALTER TABLE count_expected RENAME TO legacy_count_expected;
ALTER TABLE reviewed_counts RENAME TO legacy_reviewed_counts;

CREATE TABLE documents(
 id TEXT PRIMARY KEY NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('receipt','issue','transfer','adjustment')),
 state TEXT NOT NULL CHECK(state IN ('draft','posted','cancelled','reversed')),
 version INTEGER NOT NULL DEFAULT 1 CHECK(typeof(version)='integer' AND version>0),
 original TEXT UNIQUE REFERENCES documents,
 CHECK(original IS NULL OR (original<>id AND kind='adjustment' AND state IN ('draft','posted')))
);
CREATE TABLE document_lines(
 document TEXT NOT NULL REFERENCES documents ON DELETE CASCADE,
 ordinal INTEGER NOT NULL CHECK(typeof(ordinal)='integer' AND ordinal>=0),
 ${inputs}
 entered_unit TEXT,
 base_unit TEXT,
 numerator INTEGER CHECK(typeof(numerator)='integer' AND numerator>0 OR numerator IS NULL),
 denominator INTEGER CHECK(typeof(denominator)='integer' AND denominator>0 OR denominator IS NULL),
 base INTEGER CHECK(typeof(base)='integer' AND base>=0 OR base IS NULL),
 direction TEXT CHECK(direction IN ('INCREASE','DECREASE')),
 snapshot TEXT,
 PRIMARY KEY(document,ordinal),
 UNIQUE(document,ordinal,item),
 CHECK((numerator IS NULL)=(denominator IS NULL)),
 ${locationChecks}
);
CREATE INDEX document_lines_item ON document_lines(item);
CREATE INDEX document_lines_source ON document_lines(source,document);
CREATE INDEX document_lines_destination ON document_lines(destination,document);
CREATE INDEX document_lines_unresolved_source ON document_lines(unresolved_source,document) WHERE unresolved_source IS NOT NULL;
CREATE INDEX document_lines_unresolved_destination ON document_lines(unresolved_destination,document) WHERE unresolved_destination IS NOT NULL;

CREATE TABLE count_sessions(
 id TEXT PRIMARY KEY NOT NULL,
 location TEXT REFERENCES locations,
 state TEXT NOT NULL CHECK(state IN ('draft','review','posted','cancelled')),
 version INTEGER NOT NULL DEFAULT 1 CHECK(typeof(version)='integer' AND version>0),
 adjustment TEXT UNIQUE REFERENCES documents,
 active_location TEXT GENERATED ALWAYS AS (CASE WHEN state IN ('draft','review') THEN location END) VIRTUAL,
 UNIQUE(active_location,id),
 CHECK(state NOT IN ('draft','review') OR location IS NOT NULL),
 CHECK((state='posted')=(adjustment IS NOT NULL)),
 CHECK(adjustment IS NULL OR adjustment=id),
 FOREIGN KEY(active_location,id) REFERENCES count_locks(location,document) DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE count_lines(
 document TEXT NOT NULL REFERENCES count_sessions ON DELETE CASCADE,
 ordinal INTEGER NOT NULL CHECK(typeof(ordinal)='integer' AND ordinal>=0),
 ${inputs}
 PRIMARY KEY(document,ordinal),
 ${locationChecks}
);
CREATE INDEX count_lines_item ON count_lines(item);
CREATE INDEX count_lines_source ON count_lines(source,document);
CREATE INDEX count_lines_destination ON count_lines(destination,document);
CREATE INDEX count_lines_unresolved_source ON count_lines(unresolved_source,document) WHERE unresolved_source IS NOT NULL;
CREATE INDEX count_lines_unresolved_destination ON count_lines(unresolved_destination,document) WHERE unresolved_destination IS NOT NULL;
CREATE TABLE count_locks(
 location TEXT PRIMARY KEY NOT NULL REFERENCES locations,
 document TEXT NOT NULL UNIQUE REFERENCES count_sessions,
 UNIQUE(location,document),
 FOREIGN KEY(location,document) REFERENCES count_sessions(active_location,id) DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE count_expected(
 document TEXT NOT NULL REFERENCES count_sessions,
 item TEXT NOT NULL REFERENCES stock_items,
 expected INTEGER NOT NULL CHECK(typeof(expected)='integer' AND expected>0),
 PRIMARY KEY(document,item)
);
CREATE INDEX count_expected_item ON count_expected(item);
CREATE TABLE reviewed_counts(
 document TEXT NOT NULL REFERENCES count_sessions,
 item TEXT NOT NULL REFERENCES stock_items,
 base INTEGER NOT NULL CHECK(typeof(base)='integer' AND base>=0),
 snapshot TEXT NOT NULL,
 PRIMARY KEY(document,item)
);
CREATE INDEX reviewed_counts_item ON reviewed_counts(item);

CREATE TABLE movements(
 id INTEGER PRIMARY KEY,
 document TEXT NOT NULL REFERENCES documents,
 line INTEGER NOT NULL,
 item TEXT NOT NULL REFERENCES stock_items ON DELETE RESTRICT,
 location TEXT NOT NULL REFERENCES locations,
 delta INTEGER NOT NULL CHECK(typeof(delta)='integer' AND delta<>0),
 snapshot TEXT NOT NULL,
 UNIQUE(document,line,location),
 FOREIGN KEY(document,line,item) REFERENCES document_lines(document,ordinal,item)
);
CREATE INDEX movements_history ON movements(item,location,id);
CREATE INDEX movements_location ON movements(location);
CREATE TABLE receipts(command TEXT PRIMARY KEY, document TEXT NOT NULL UNIQUE REFERENCES documents, fingerprint TEXT NOT NULL);
CREATE VIEW inventory_documents AS
 SELECT h.rowid AS display_order,h.id,CASE WHEN h.original IS NOT NULL THEN 'reversal' ELSE h.kind END kind,
   CASE WHEN h.state='reversed' THEN 'posted' ELSE h.state END state,
   h.version,${inputJson("document_lines")} lines,h.original,NULL location,h.state canonical_state
 FROM documents h WHERE NOT EXISTS(SELECT 1 FROM count_sessions c WHERE c.adjustment=h.id)
 UNION ALL
 SELECT h.rowid,h.id,'count',h.state,h.version,${inputJson("count_lines")},NULL,l.location,h.state
 FROM count_sessions h LEFT JOIN count_locks l ON l.document=h.id;
`;

function inputJson(table: "document_lines" | "count_lines") {
  return `(SELECT json_group_array(json_patch('{}',json_object(
    'item',item,'location',coalesce(source,unresolved_source),'destination',coalesce(destination,unresolved_destination),
    'quantity',quantity,'packaging',packaging,'adjustment',input_adjustment)))
    FROM (SELECT * FROM ${table} WHERE document=h.id ORDER BY ordinal))`;
}

function catalogGuard(table: string, owner: string) {
  const references = ["document_lines", "count_lines", "count_expected", "reviewed_counts"]
    .map(name => `EXISTS(SELECT 1 FROM ${name} r JOIN stock_items s ON s.id=r.item WHERE s.${owner}=OLD.id)`)
    .join(" OR ");
  return `CREATE TRIGGER lock_${table}_base BEFORE UPDATE OF base_unit_id ON ${table}
    WHEN NEW.base_unit_id<>OLD.base_unit_id AND (${references})
    BEGIN SELECT RAISE(ABORT,'base unit has stock history'); END;`;
}

export const finishNormalizedStock = `
DROP TABLE legacy_receipts;
DROP TABLE legacy_movements;
DROP TABLE legacy_count_locks;
DROP TABLE legacy_count_expected;
DROP TABLE legacy_reviewed_counts;
DROP TABLE document_items;
DROP TABLE legacy_documents;

CREATE TRIGGER add_movement BEFORE INSERT ON movements BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM movements WHERE id=NEW.id)
   OR EXISTS(SELECT 1 FROM movements WHERE document=NEW.document AND line=NEW.line AND location=NEW.location)
   THEN RAISE(ABORT,'posted movement') END;
 SELECT CASE WHEN (SELECT state FROM documents WHERE id=NEW.document) IS NOT 'draft'
   THEN RAISE(ABORT,'closed document') END;
END;
CREATE TRIGGER immutable_movement BEFORE UPDATE ON movements BEGIN SELECT RAISE(ABORT,'posted movement'); END;
CREATE TRIGGER retain_movement BEFORE DELETE ON movements BEGIN SELECT RAISE(ABORT,'posted movement'); END;
CREATE TRIGGER retain_document BEFORE DELETE ON documents WHEN OLD.state IN ('posted','reversed')
 BEGIN SELECT RAISE(ABORT,'posted document'); END;
CREATE TRIGGER protect_document_insert BEFORE INSERT ON documents BEGIN
 SELECT CASE WHEN NEW.state='reversed' OR EXISTS(
   SELECT 1 FROM documents WHERE state IN ('posted','reversed')
     AND (id=NEW.id OR rowid=NEW.rowid OR original=NEW.original))
   THEN RAISE(ABORT,'posted document') END;
 SELECT CASE WHEN NEW.original IS NOT NULL AND (NEW.state<>'draft' OR NOT EXISTS(
   SELECT 1 FROM documents WHERE id=NEW.original AND state='posted' AND original IS NULL))
   THEN RAISE(ABORT,'invalid compensation') END;
END;
CREATE TRIGGER immutable_document BEFORE UPDATE ON documents
 WHEN OLD.state IN ('posted','reversed') OR NEW.state='reversed' OR NEW.original IS NOT OLD.original
 BEGIN
 SELECT CASE WHEN NOT (OLD.state='posted' AND NEW.state='reversed' AND NEW.id=OLD.id AND NEW.rowid=OLD.rowid
   AND NEW.kind=OLD.kind AND NEW.version=OLD.version+1 AND NEW.original IS OLD.original
   AND EXISTS(SELECT 1 FROM documents WHERE original=OLD.id AND state='posted'))
   THEN RAISE(ABORT,'posted document') END;
END;
CREATE TRIGGER post_compensation AFTER UPDATE OF state ON documents
 WHEN OLD.state='draft' AND NEW.state='posted' AND NEW.original IS NOT NULL
 BEGIN
 SELECT CASE WHEN (SELECT state FROM documents WHERE id=NEW.original) IS NOT 'posted' OR EXISTS(
   SELECT line,item,location,delta,snapshot FROM movements WHERE document=NEW.id
   EXCEPT SELECT line,item,location,-delta,snapshot FROM movements WHERE document=NEW.original
 ) OR EXISTS(
   SELECT line,item,location,delta,snapshot FROM movements WHERE document=NEW.original
   EXCEPT SELECT line,item,location,-delta,snapshot FROM movements WHERE document=NEW.id
 ) THEN RAISE(ABORT,'invalid compensation movements') END;
 UPDATE documents SET state='reversed',version=version+1 WHERE id=NEW.original;
 END;

${["INSERT", "UPDATE", "DELETE"].map(operation => {
  const refs = operation === "UPDATE" ? ["NEW", "OLD"] : [operation === "DELETE" ? "OLD" : "NEW"];
  return `CREATE TRIGGER protect_document_line_${operation.toLowerCase()} BEFORE ${operation} ON document_lines
   WHEN ${refs.map(ref => `(SELECT state FROM documents WHERE id=${ref}.document) IN ('posted','reversed')`).join(" OR ")}
   BEGIN SELECT RAISE(ABORT,'posted document line'); END;
   CREATE TRIGGER protect_count_line_${operation.toLowerCase()} BEFORE ${operation} ON count_lines
   WHEN ${refs.map(ref => `(SELECT state FROM count_sessions WHERE id=${ref}.document) <> 'draft'`).join(" OR ")}
   BEGIN SELECT RAISE(ABORT,'closed count inputs'); END;`;
}).join("\n")}

CREATE TRIGGER lock_active_count BEFORE INSERT ON count_locks WHEN NOT EXISTS(
 SELECT 1 FROM count_sessions WHERE id=NEW.document AND active_location=NEW.location)
 BEGIN SELECT RAISE(ABORT,'inactive count session'); END;
CREATE TRIGGER immutable_count_lock BEFORE UPDATE ON count_locks
 BEGIN SELECT RAISE(ABORT,'immutable count lock'); END;

${catalogGuard("products", "product_id")}
${catalogGuard("product_variants", "variant_id")}
UPDATE app_metadata SET value='9',updated_at=CURRENT_TIMESTAMP WHERE key='schema_version';
`;
