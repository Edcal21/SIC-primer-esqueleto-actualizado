UPDATE "reportes_catalogo"
SET "orden" = "orden" + 1
WHERE "orden" >= 2
  AND NOT EXISTS (
    SELECT 1 FROM "reportes_catalogo" WHERE "tipo" = 'flujo-efectivo-directo'
  );

INSERT INTO "reportes_catalogo" (
  "tipo", "titulo", "descripcion", "icono", "orden", "estado", "actualizado_en"
) VALUES (
  'flujo-efectivo-directo',
  'Estado de flujo de efectivo directo',
  'Presenta cobros y pagos a partir de la balanza y el Estado de Situación Financiera.',
  'bank',
  2,
  'activo',
  now()
)
ON CONFLICT ("tipo") DO UPDATE SET
  "titulo" = EXCLUDED."titulo",
  "descripcion" = EXCLUDED."descripcion",
  "icono" = EXCLUDED."icono",
  "orden" = EXCLUDED."orden",
  "estado" = EXCLUDED."estado",
  "actualizado_en" = now();
