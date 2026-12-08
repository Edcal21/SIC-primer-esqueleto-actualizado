UPDATE "reportes_catalogo"
SET
  "titulo" = 'Estado de flujo de efectivo indirecto',
  "actualizado_en" = now()
WHERE "tipo" = 'flujo-efectivo';
