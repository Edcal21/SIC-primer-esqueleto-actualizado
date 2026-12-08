import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type { ReporteFinanciero } from "./reportes";

const rutaHoja = "xl/worksheets/sheet1.xml";

function escaparXml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function reemplazarCelda(xml: string, referencia: string, contenido: string, tipo?: "inlineStr") {
  const patron = new RegExp(`<c([^>]*\\br="${referencia}"[^>]*)>[\\s\\S]*?<\\/c>`);
  if (!patron.test(xml)) throw new Error(`La plantilla no contiene la celda ${referencia}`);
  return xml.replace(patron, (_celda, atributos: string) => {
    const limpios = atributos.replace(/\s+t="[^"]*"/g, "");
    return `<c${limpios}${tipo ? ` t="${tipo}"` : ""}>${contenido}</c>`;
  });
}

const celdaTexto = (value: string) => `<is><t xml:space="preserve">${escaparXml(value)}</t></is>`;
const celdaNumero = (value: number, formula?: string) => `${formula ? `<f>${escaparXml(formula)}</f>` : ""}<v>${Number.isFinite(value) ? value : 0}</v>`;
const clave = (value: string) => value.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ");

function textoCorte(periodo: string) {
  const [year, month] = periodo.split("-").map(Number);
  const fecha = new Date(Date.UTC(year, month, 0));
  const mes = new Intl.DateTimeFormat("es-NI", { month: "long", timeZone: "UTC" }).format(fecha).toUpperCase();
  return `AL ${fecha.getUTCDate()} DE ${mes} ${year}`;
}

function retirarCadenaCalculo(archivos: Record<string, Uint8Array>) {
  delete archivos["xl/calcChain.xml"];
  const relsRuta = "xl/_rels/workbook.xml.rels";
  let rels = strFromU8(archivos[relsRuta]);
  rels = rels.replace(/<Relationship\b[^>]*Type="[^"]*\/calcChain"[^>]*\/>/g, "");
  archivos[relsRuta] = strToU8(rels);
  const tiposRuta = "[Content_Types].xml";
  let tipos = strFromU8(archivos[tiposRuta]);
  tipos = tipos.replace(/<Override\b[^>]*PartName="\/xl\/calcChain\.xml"[^>]*\/>/g, "");
  archivos[tiposRuta] = strToU8(tipos);
}

/** Conserva la presentación, firmas y fórmulas del formato oficial de flujo directo. */
export function exportarFlujoDirectoExcel(reporte: ReporteFinanciero, plantilla: ArrayBuffer): Uint8Array {
  if (reporte.tipo !== "flujo-efectivo-directo" || !reporte.periodoFuente || !reporte.periodoComparativoFuente) {
    throw new Error("El reporte no contiene los períodos requeridos para exportar Excel");
  }
  const archivos = unzipSync(new Uint8Array(plantilla));
  let hoja = strFromU8(archivos[rutaHoja]);
  const valores = new Map(reporte.filas.map(fila => [clave(fila.concepto), fila.actual]));
  const valor = (concepto: string) => valores.get(clave(concepto)) ?? 0;
  const anioComparativo = reporte.periodoComparativoFuente.slice(0, 4);

  hoja = reemplazarCelda(hoja, "B4", celdaTexto("ESTADO DE FLUJO DE EFECTIVO DIRECTO"), "inlineStr");
  hoja = reemplazarCelda(hoja, "B5", celdaTexto(textoCorte(reporte.periodoFuente)), "inlineStr");
  hoja = reemplazarCelda(hoja, "B19", celdaTexto(`Utilidades / Pérdidas del Ejercicio ${anioComparativo}`), "inlineStr");
  hoja = reemplazarCelda(hoja, "B25", celdaTexto(`Variación Neta de Efectivo en el Período ${reporte.periodoFuente.slice(0, 4)}`), "inlineStr");

  const celdas: [string, string][] = [
    ["D7", "Ingresos Corrientes"], ["D8", "Otros ingresos"], ["D9", "Menos Variación en Cuentas por Cobrar"],
    ["D12", "Pagos Efectuados por Gastos Corrientes"], ["D13", "Pagos Realizados por Gastos Variables"],
    ["D14", "Pago Mínimo Definitivo"], ["D15", "Documentos y Cuentas por pagar C/P"],
    ["D16", "Impuestos y Obligaciones Tributarias"], ["D17", "Aportes y Prestaciones por pagar"],
    ["D18", "Resultados de Ejercicios Anteriores"], ["D19", `Utilidades / Pérdidas del Ejercicio ${anioComparativo}`],
    ["D22", "Propiedad Planta y Equipo"], ["D26", "Efectivo al inicio del año"], ["D27", "Efectivo al final del período"],
  ];
  for (const [celda, concepto] of celdas) hoja = reemplazarCelda(hoja, celda, celdaNumero(valor(concepto)));
  hoja = reemplazarCelda(hoja, "D10", celdaNumero(valor("Efectivo Recibido en Actividades de Operación"), "SUM(D7:D9)"));
  hoja = reemplazarCelda(hoja, "D20", celdaNumero(valor("Efectivo Pagado en Actividades de Operación"), "SUM(D12:D19)"));
  hoja = reemplazarCelda(hoja, "D23", celdaNumero(valor("Efectivo Pagado en Actividades de Inversión"), "SUM(D22)"));
  hoja = reemplazarCelda(hoja, "D25", celdaNumero(valor("Variación Neta de Efectivo en el Período"), "SUM(D10,D20,D23)"));
  hoja = reemplazarCelda(hoja, "D28", celdaNumero(valor("Incremento neto de efectivo y equivalentes de efectivo"), "D27-D26"));
  hoja = reemplazarCelda(hoja, "D29", celdaNumero(valor("Diferencia"), "+D28-D25"));
  archivos[rutaHoja] = strToU8(hoja);

  const rutaLibro = "xl/workbook.xml";
  let libro = strFromU8(archivos[rutaLibro]);
  const nombreHoja = escaparXml(`Flujo directo ${reporte.periodoFuente}`.slice(0, 31));
  libro = libro.replace(/<sheet\b[^>]*\/>/, etiqueta => etiqueta.replace(/name="[^"]*"/, `name="${nombreHoja}"`).replace(/\sstate="[^"]*"/g, ""));
  if (/<calcPr[^>]*\/>/.test(libro)) libro = libro.replace(/<calcPr[^>]*\/>/, '<calcPr calcMode="auto" fullCalcOnLoad="1" forceFullCalc="1"/>');
  else libro = libro.replace(/<\/workbook>/, '<calcPr calcMode="auto" fullCalcOnLoad="1" forceFullCalc="1"/></workbook>');
  archivos[rutaLibro] = strToU8(libro);
  retirarCadenaCalculo(archivos);
  return zipSync(archivos, { level: 6 });
}
