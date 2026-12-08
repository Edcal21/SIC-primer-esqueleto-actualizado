import { asc, desc, eq, like } from "drizzle-orm";
import type { getDb } from "../db";
import { importacionesBalanza, importacionesEstadoResultado, importacionesSituacionFinanciera, lineasBalanza, lineasEstadoResultado, lineasSituacionFinanciera, reportesCatalogo } from "../db/schema";

export type TipoReporte = "flujo-efectivo" | "flujo-efectivo-directo" | "balanza-anual" | "cambio-patrimonio" | "situacion-comparativa" | "resultado-comparativo" | "minutas";
export type Granularidad = "dia" | "mes" | "trimestre" | "anio";
export type FilaReporte = { concepto: string; codigo?: string; actual: number; anterior?: number; variacion?: number; valores?: number[]; esTotal?: boolean; esEncabezado?: boolean };
export type ValidacionReporte = { conciliado: boolean; diferencias: { concepto: string; calculado: number; estadoFinanciero: number; diferencia: number }[] };
export type ReporteFinanciero = { tipo: TipoReporte; titulo: string; descripcion: string; periodo: number; periodoComparativo?: number; periodoFuente?: string; periodoComparativoFuente?: string; granularidad?: Granularidad; moneda: "NIO"; fuente: string; columnas: string[]; filas: FilaReporte[]; validacion?: ValidacionReporte; generadoEn: string };
type Db = ReturnType<typeof getDb>;
type BalanzaPeriodo = { periodo: string; filas: { codigo: string; concepto: string; debe: number; haber: number; saldo: number }[] };
type SituacionPeriodo = { periodo: string; filas: { concepto: string; saldoFinal: number; esTotal: boolean }[] };
type EstadoResultadoPeriodo = { periodo: string; filas: { concepto: string; saldoFinal: number; esTotal: boolean }[] };
const filaComparativa = (concepto:string, actual:number, anterior:number, extra:Partial<FilaReporte>={}):FilaReporte => ({ concepto, actual, anterior, variacion:actual-anterior, ...extra });
const ceroLimpio = (valor: number) => Object.is(valor, -0) ? 0 : valor;

export const catalogoReportes: { tipo: TipoReporte; titulo: string; descripcion: string }[] = [
  { tipo:"flujo-efectivo", titulo:"Estado de flujo de efectivo indirecto", descripcion:"Compara el Saldo Final del Estado de Situación Financiera entre períodos." },
  { tipo:"flujo-efectivo-directo", titulo:"Estado de flujo de efectivo directo", descripcion:"Presenta cobros y pagos a partir de la balanza y el Estado de Situación Financiera." },
  { tipo:"balanza-anual", titulo:"Balanza de comprobación anual", descripcion:"Saldos deudores y acreedores acumulados del período." },
  { tipo:"cambio-patrimonio", titulo:"Estado de cambio en el patrimonio", descripcion:"Movimientos que explican la variación del patrimonio institucional." },
  { tipo:"situacion-comparativa", titulo:"Estado de situación comparativo", descripcion:"Activos, pasivos y patrimonio comparados entre dos períodos." },
  { tipo:"resultado-comparativo", titulo:"Estado de resultado comparativo", descripcion:"Ingresos, gastos y resultado neto comparados entre dos períodos." },
  { tipo:"minutas", titulo:"Reporte de minutas", descripcion:"Minutas ingresadas filtradas por iglesia y período de tiempo." },
];

export function esTipoReporte(value:string): value is TipoReporte { return catalogoReportes.some(item=>item.tipo===value); }

export async function obtenerCatalogoReportes(db: Db) {
  try {
    const rows = await db.select({
      tipo: reportesCatalogo.tipo,
      titulo: reportesCatalogo.titulo,
      descripcion: reportesCatalogo.descripcion,
      icono: reportesCatalogo.icono,
    }).from(reportesCatalogo).where(eq(reportesCatalogo.estado, "activo")).orderBy(asc(reportesCatalogo.orden));
    if (!rows.length) return catalogoReportes.map((item, index) => ({ ...item, icono: ["bank", "bank", "catalog", "dashboard", "reports", "entry", "reports"][index] ?? "reports" }));
    const disponibles = rows.map(row => ({ ...row, tipo: row.tipo as TipoReporte }));
    if (!disponibles.some(item => item.tipo === "minutas")) disponibles.push({ ...catalogoReportes.find(item => item.tipo === "minutas")!, icono: "reports" });
    return disponibles;
  } catch {
    return catalogoReportes.map((item, index) => ({ ...item, icono: ["bank", "bank", "catalog", "dashboard", "reports", "entry", "reports"][index] ?? "reports" }));
  }
}

function datosPeriodo(granularidad:Granularidad, periodo:string){
  const anio=Number(periodo.slice(0,4)); if(!Number.isInteger(anio) || anio < 2000 || anio > 2100)throw new Error("Período inválido");
  if(granularidad==="anio")return{anio,factor:1,etiqueta:String(anio)};
  if(granularidad==="trimestre"){const quarter=Number(periodo.split("T")[1]);if(quarter<1||quarter>4)throw new Error("Trimestre inválido");return{anio,factor:.25,etiqueta:`T${quarter} ${anio}`};}
  if(granularidad==="mes"){const month=Number(periodo.slice(5,7));if(month<1||month>12)throw new Error("Mes inválido");const etiqueta=new Intl.DateTimeFormat("es-NI",{month:"long",year:"numeric",timeZone:"UTC"}).format(new Date(Date.UTC(anio,month-1,1)));return{anio,factor:1/12,etiqueta};}
  const date=new Date(`${periodo}T00:00:00Z`);if(Number.isNaN(date.getTime()))throw new Error("Fecha inválida");return{anio,factor:1/365,etiqueta:new Intl.DateTimeFormat("es-NI",{day:"2-digit",month:"short",year:"numeric",timeZone:"UTC"}).format(date)};
}

export const periodoCierreReporte = (granularidad: Granularidad, periodo: string) => {
  if (granularidad === "anio") return `${periodo.slice(0, 4)}-12`;
  if (granularidad === "trimestre") {
    const trimestre = Number(periodo.split("T")[1]);
    if (!Number.isInteger(trimestre) || trimestre < 1 || trimestre > 4) throw new Error("Trimestre inválido");
    return `${periodo.slice(0, 4)}-${String(trimestre * 3).padStart(2, "0")}`;
  }
  return periodo.slice(0, 7);
};
const periodoBalanza = periodoCierreReporte;
const periodoEstadoResultado = periodoCierreReporte;
const claseCuenta = (codigo: string) => codigo.startsWith("1") ? "activo" : codigo.startsWith("2") ? "pasivo" : codigo.startsWith("3") ? "patrimonio" : codigo.startsWith("4") ? "ingreso" : codigo.startsWith("5") ? "gasto" : "otra";

async function obtenerBalanza(db: Db, periodo: string): Promise<BalanzaPeriodo | null> {
  const [importacion] = await db.select().from(importacionesBalanza).where(eq(importacionesBalanza.periodo, periodo)).orderBy(desc(importacionesBalanza.creadoEn)).limit(1);
  if (!importacion) return null;
  const filas = await db.select().from(lineasBalanza).where(eq(lineasBalanza.importacionId, importacion.id));
  return { periodo: importacion.periodo, filas: filas.map(fila => ({ codigo: fila.cuentaCodigo, concepto: fila.cuentaNombre, debe: Number(fila.debe), haber: Number(fila.haber), saldo: Number(fila.saldo) })) };
}

async function obtenerBalanzasAnio(db: Db, anio: number): Promise<BalanzaPeriodo[]> {
  const importaciones = await db.select().from(importacionesBalanza)
    .where(like(importacionesBalanza.periodo, `${anio}-%`))
    .orderBy(desc(importacionesBalanza.creadoEn));
  const ultimaPorMes = new Map<string, typeof importaciones[number]>();
  for (const importacion of importaciones) {
    if (!ultimaPorMes.has(importacion.periodo)) ultimaPorMes.set(importacion.periodo, importacion);
  }
  const periodos: BalanzaPeriodo[] = [];
  for (const importacion of [...ultimaPorMes.values()].sort((a, b) => a.periodo.localeCompare(b.periodo))) {
    const filas = await db.select().from(lineasBalanza).where(eq(lineasBalanza.importacionId, importacion.id));
    periodos.push({
      periodo: importacion.periodo,
      filas: filas.map(fila => ({ codigo: fila.cuentaCodigo, concepto: fila.cuentaNombre, debe: Number(fila.debe), haber: Number(fila.haber), saldo: Number(fila.saldo) })),
    });
  }
  return periodos;
}

async function obtenerEstadoResultado(db: Db, periodo: string): Promise<EstadoResultadoPeriodo | null> {
  const [importacion] = await db.select().from(importacionesEstadoResultado)
    .where(eq(importacionesEstadoResultado.periodo, periodo))
    .orderBy(desc(importacionesEstadoResultado.creadoEn)).limit(1);
  if (!importacion) return null;
  const filas = await db.select().from(lineasEstadoResultado)
    .where(eq(lineasEstadoResultado.importacionId, importacion.id))
    .orderBy(asc(lineasEstadoResultado.numeroLinea));
  return {
    periodo: importacion.periodo,
    filas: filas.map(fila => ({ concepto: fila.concepto, saldoFinal: Number(fila.saldoFinal), esTotal: fila.esTotal })),
  };
}

async function obtenerSituacionFinanciera(db: Db, periodo: string): Promise<SituacionPeriodo | null> {
  const [importacion] = await db.select().from(importacionesSituacionFinanciera)
    .where(eq(importacionesSituacionFinanciera.periodo, periodo))
    .orderBy(desc(importacionesSituacionFinanciera.creadoEn)).limit(1);
  if (!importacion) return null;
  const filas = await db.select().from(lineasSituacionFinanciera)
    .where(eq(lineasSituacionFinanciera.importacionId, importacion.id))
    .orderBy(asc(lineasSituacionFinanciera.numeroLinea));
  return { periodo: importacion.periodo, filas: filas.map(fila => ({ concepto: fila.concepto, saldoFinal: Number(fila.saldoFinal), esTotal: fila.esTotal })) };
}

const claveConcepto = (concepto: string) => concepto.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ");

const saldoPorConcepto = (periodo: SituacionPeriodo | null, ...conceptos: string[]) => {
  const claves = conceptos.map(claveConcepto);
  return periodo?.filas.find(fila => claves.includes(claveConcepto(fila.concepto)))?.saldoFinal ?? 0;
};
const variacionSaldo = (actual: SituacionPeriodo, anterior: SituacionPeriodo | null, ...conceptos: string[]) =>
  saldoPorConcepto(actual, ...conceptos) - saldoPorConcepto(anterior, ...conceptos);
const variacionPasivo = (actual: SituacionPeriodo, anterior: SituacionPeriodo | null, ...conceptos: string[]) =>
  -variacionSaldo(actual, anterior, ...conceptos);
const saldoBalanzaPorConcepto = (periodo: BalanzaPeriodo, ...conceptos: string[]) => {
  const claves = conceptos.map(claveConcepto);
  const exacta = periodo.filas.find(fila => claves.includes(claveConcepto(fila.concepto)));
  if (exacta) return exacta.saldo;
  const aproximada = periodo.filas.find(fila => claves.some(clave => claveConcepto(fila.concepto).startsWith(clave)));
  return aproximada?.saldo ?? 0;
};
const sumar = (valores: number[]) => valores.reduce((total, valor) => total + valor, 0);
const totalExcedentes = (periodo: SituacionPeriodo | null) => sumar([
  saldoPorConcepto(periodo, "Excedente Ingresos s/Egresos acumulados"),
  saldoPorConcepto(periodo, "Excedente Ingresos s/Egresos del ejercicio"),
]);
const etiquetaFinPeriodo = (periodo: string) => {
  const [year, month] = periodo.split("-").map(Number);
  const fecha = new Date(Date.UTC(year, month, 0));
  const mes = new Intl.DateTimeFormat("es-NI", { month: "long", timeZone: "UTC" }).format(fecha);
  return `Efectivo al ${fecha.getUTCDate()} de ${mes.charAt(0).toUpperCase()}${mes.slice(1)} ${year}`;
};

/** Construye las líneas del formato oficial a partir de las variaciones de Saldo Final. */
export function reporteFlujoDesdeSituaciones(actual: SituacionPeriodo, anterior: SituacionPeriodo | null, etiqueta: string, etiquetaComparativa: string): ReporteFinanciero {
  const utilidad = ceroLimpio(-(totalExcedentes(actual) - totalExcedentes(anterior)));
  const depreciacion = sumar([
    variacionSaldo(actual, anterior, "DEPRECIACION DE VEHICULOS"),
    variacionSaldo(actual, anterior, "DEPRECIACION DE MOB Y EQUIPO", "DEPRECIACION DE MOBILIARIO Y EQUIPOS"),
  ]);
  const operacion = [
    utilidad,
    depreciacion,
    0, 0, 0, 0,
    variacionSaldo(actual, anterior, "Total ACTIVOS POR IMPUESTOS DIFERIDOS"),
    0, 0, 0,
    variacionPasivo(actual, anterior, "Total ACREEDORES COMERCIALES"),
    0,
    variacionPasivo(actual, anterior, "Total IMPUESTOS CORRIENTES POR PAGAR"),
    0,
    variacionPasivo(actual, anterior, "Total OBLIGACIONES A C/P POR BENEF. A LOS EMPLEADOS"),
    0, 0,
  ];
  const cambioDeAnio = Boolean(anterior && actual.periodo.slice(0, 4) !== anterior.periodo.slice(0, 4));
  const excedenteAcumulado = cambioDeAnio ? -totalExcedentes(anterior) : 0;
  const inversion = [
    variacionSaldo(actual, anterior, "EDIFICIOS"),
    variacionSaldo(actual, anterior, "MOBILIARIO Y EQUIPOS", "MOBILIARIO Y EQUIPO DE OFICINA"),
    variacionSaldo(actual, anterior, "VEHICULOS"),
    variacionSaldo(actual, anterior, "TERRENOS"),
    variacionSaldo(actual, anterior, "Total INCREMENTO O DECREMENTO"),
    excedenteAcumulado,
  ];
  const totalOperacion = sumar(operacion), totalInversion = sumar(inversion);
  const aumentoNeto = -totalOperacion - totalInversion;
  const efectivoInicial = saldoPorConcepto(anterior, "Total ACTIVOS CORRIENTES");
  const efectivoFinal = efectivoInicial + aumentoNeto;
  const nombresOperacion = ["Utilidad o pérdida del período", "Depreciación", "Cuentas por cobrar a empleados", "Anticipos a justificar", "Cuentas por cobrar por servicios", "Deudores comerciales y otras cuentas por Cobrar", "Impuestos pagados por adelantado", "Pagos anticipados", "Depósito en garantía", "Póliza de seguros", "Acreedores Comerciales", "Certificados a plazo fijo (fondos restringidos)", "Impuestos por pagar", "Retenciones por pagar", "Gastos acumulados por pagar", "Cuentas transitorias", "Depósito sin identificar"];
  const nombresInversion = ["Edificios", "Mobiliario y Equipo de Oficina", "Vehículos", "Terrenos", "Incremento o Decremento", "Excedente Ingresos/Egresos Acumulados"];
  const filas: FilaReporte[] = [
    { concepto: "Actividades de operación", actual: 0, esTotal: true, esEncabezado: true },
    { concepto: "Flujo de efectivo de las actividades de operación", actual: 0, esTotal: true, esEncabezado: true },
    ...nombresOperacion.map((concepto, index) => ({ concepto, actual: operacion[index] })),
    { concepto: "Efectivo neto utilizado en las actividades de operación", actual: totalOperacion, esTotal: true },
    { concepto: "Flujo de efectivo de las actividades de inversión", actual: 0, esTotal: true, esEncabezado: true },
    { concepto: "Patrimonio", actual: variacionSaldo(actual, anterior, "Total PATRIMONIO IGLESIA UNIVERSAL DEL REINO DE DIOS") },
    ...nombresInversion.map((concepto, index) => ({ concepto, actual: inversion[index] })),
    { concepto: "Efectivo neto utilizado en las actividades de inversión", actual: totalInversion, esTotal: true },
    { concepto: "Efectivo neto utilizado en las actividades de financiamiento", actual: 0, esTotal: true },
    { concepto: "Aumento (Disminución) neto en el efectivo", actual: aumentoNeto, esTotal: true },
    { concepto: etiquetaFinPeriodo(anterior?.periodo ?? actual.periodo), actual: efectivoInicial, esTotal: true },
    { concepto: etiquetaFinPeriodo(actual.periodo), actual: efectivoFinal, esTotal: true },
  ];
  const meta = catalogoReportes.find(item => item.tipo === "flujo-efectivo")!;
  return {
    tipo: "flujo-efectivo", titulo: meta.titulo, descripcion: meta.descripcion,
    periodo: Number(actual.periodo.slice(0, 4)), periodoComparativo: anterior ? Number(anterior.periodo.slice(0, 4)) : undefined,
    periodoFuente: actual.periodo, periodoComparativoFuente: anterior?.periodo,
    moneda: "NIO", fuente: `Estado de Situación Financiera ${actual.periodo}`,
    columnas: ["Concepto", `${etiqueta} vs ${etiquetaComparativa}`], filas, generadoEn: new Date().toISOString(),
  };
}

/** Construye el flujo directo combinando saldos de la balanza y variaciones del Estado de Situación Financiera. */
export function reporteFlujoDirectoDesdeFuentes(actual: SituacionPeriodo, anterior: SituacionPeriodo, balanza: BalanzaPeriodo, etiqueta: string): ReporteFinanciero {
  const ingresosCorrientes = redondearCentavos(saldoBalanzaPorConcepto(balanza, "DIEZMOS / OFRENDAS", "DIEZMOS/OFRENDAS"));
  const otrosIngresos = redondearCentavos(saldoBalanzaPorConcepto(balanza, "OTROS INGRESOS"));
  const variacionCuentasCobrar = 0;
  const recibidoOperacion = redondearCentavos(ingresosCorrientes + otrosIngresos + variacionCuentasCobrar);

  const pagosGastosCorrientes = redondearCentavos(-saldoBalanzaPorConcepto(balanza, "GASTOS ADMINISTRATIVOS"));
  const pagosGastosVariables = redondearCentavos(-saldoBalanzaPorConcepto(balanza, "GASTOS DE SERVICIOS"));
  const pagoMinimoDefinitivo = redondearCentavos(-variacionSaldo(actual, anterior, "Total ACTIVOS POR IMPUESTOS DIFERIDOS"));
  const documentosPagar = redondearCentavos(variacionSaldo(actual, anterior, "Total ACREEDORES COMERCIALES"));
  const impuestosPagar = redondearCentavos(variacionSaldo(actual, anterior, "Total IMPUESTOS CORRIENTES POR PAGAR"));
  const aportesPagar = redondearCentavos(variacionSaldo(actual, anterior, "Total OBLIGACIONES A C/P POR BENEF. A LOS EMPLEADOS"));
  const resultadosAnteriores = redondearCentavos(
    variacionSaldo(actual, anterior, "Incremento o Decremento del Patrimonio", "Total INCREMENTO O DECREMENTO")
    + variacionSaldo(actual, anterior, "Utilidades Acumuladas"),
  );
  const utilidadAnterior = redondearCentavos(saldoPorConcepto(anterior, "Excedente Ingresos s/Egresos acumulados"));
  const pagadoOperacion = redondearCentavos(sumar([
    pagosGastosCorrientes, pagosGastosVariables, pagoMinimoDefinitivo, documentosPagar,
    impuestosPagar, aportesPagar, resultadosAnteriores, utilidadAnterior,
  ]));

  const propiedadPlantaEquipo = redondearCentavos(-variacionSaldo(actual, anterior, "Total PROPIEDAD PLANTA Y EQUIPO"));
  const pagadoInversion = propiedadPlantaEquipo;
  const variacionNeta = redondearCentavos(recibidoOperacion + pagadoOperacion + pagadoInversion);
  const efectivoInicial = redondearCentavos(saldoPorConcepto(anterior, "Total ACTIVOS CORRIENTES"));
  const efectivoFinal = redondearCentavos(saldoPorConcepto(actual, "Total ACTIVOS CORRIENTES"));
  const incrementoEfectivo = redondearCentavos(efectivoFinal - efectivoInicial);
  const diferencia = redondearCentavos(incrementoEfectivo - variacionNeta);
  const anioComparativo = anterior.periodo.slice(0, 4);
  const filas: FilaReporte[] = [
    { concepto: "Ingresos Corrientes", actual: ingresosCorrientes },
    { concepto: "Otros ingresos", actual: otrosIngresos },
    { concepto: "Menos Variación en Cuentas por Cobrar", actual: variacionCuentasCobrar },
    { concepto: "Efectivo Recibido en Actividades de Operación", actual: recibidoOperacion, esTotal: true },
    { concepto: "Pagos Efectuados por Gastos Corrientes", actual: pagosGastosCorrientes },
    { concepto: "Pagos Realizados por Gastos Variables", actual: pagosGastosVariables },
    { concepto: "Pago Mínimo Definitivo", actual: pagoMinimoDefinitivo },
    { concepto: "Documentos y Cuentas por pagar C/P", actual: documentosPagar },
    { concepto: "Impuestos y Obligaciones Tributarias", actual: impuestosPagar },
    { concepto: "Aportes y Prestaciones por pagar", actual: aportesPagar },
    { concepto: "Resultados de Ejercicios Anteriores", actual: resultadosAnteriores },
    { concepto: `Utilidades / Pérdidas del Ejercicio ${anioComparativo}`, actual: utilidadAnterior },
    { concepto: "Efectivo Pagado en Actividades de Operación", actual: pagadoOperacion, esTotal: true },
    { concepto: "Propiedad Planta y Equipo", actual: propiedadPlantaEquipo },
    { concepto: "Efectivo Pagado en Actividades de Inversión", actual: pagadoInversion, esTotal: true },
    { concepto: "Variación Neta de Efectivo en el Período", actual: variacionNeta, esTotal: true },
    { concepto: "Efectivo al inicio del año", actual: efectivoInicial, esTotal: true },
    { concepto: "Efectivo al final del período", actual: efectivoFinal, esTotal: true },
    { concepto: "Incremento neto de efectivo y equivalentes de efectivo", actual: incrementoEfectivo, esTotal: true },
    { concepto: "Diferencia", actual: diferencia, esTotal: true },
  ];
  const meta = catalogoReportes.find(item => item.tipo === "flujo-efectivo-directo")!;
  return {
    tipo: "flujo-efectivo-directo", titulo: meta.titulo, descripcion: meta.descripcion,
    periodo: Number(actual.periodo.slice(0, 4)), periodoComparativo: Number(anterior.periodo.slice(0, 4)),
    periodoFuente: actual.periodo, periodoComparativoFuente: anterior.periodo,
    moneda: "NIO", fuente: `Estado de Situación Financiera ${actual.periodo} y ${anterior.periodo}; Balanza de Comprobación ${balanza.periodo}`,
    columnas: ["Concepto", etiqueta], filas, generadoEn: new Date().toISOString(),
  };
}

/** Compara todas las líneas importadas de dos Estados de Situación Financiera. */
export function reporteSituacionComparativaDesdeSituaciones(actual: SituacionPeriodo, anterior: SituacionPeriodo | null, etiqueta: string, etiquetaComparativa: string): ReporteFinanciero {
  const filasAnteriores = new Map<string, SituacionPeriodo["filas"]>();
  for (const fila of anterior?.filas ?? []) {
    const clave = claveConcepto(fila.concepto);
    filasAnteriores.set(clave, [...(filasAnteriores.get(clave) ?? []), fila]);
  }

  const filas: FilaReporte[] = actual.filas.map(fila => {
    const clave = claveConcepto(fila.concepto);
    const coincidencias = filasAnteriores.get(clave) ?? [];
    const filaAnterior = coincidencias.shift();
    if (coincidencias.length) filasAnteriores.set(clave, coincidencias); else filasAnteriores.delete(clave);
    return filaComparativa(fila.concepto, fila.saldoFinal, filaAnterior?.saldoFinal ?? 0, { esTotal: fila.esTotal || filaAnterior?.esTotal });
  });

  for (const pendientes of filasAnteriores.values()) {
    for (const fila of pendientes) filas.push(filaComparativa(fila.concepto, 0, fila.saldoFinal, { esTotal: fila.esTotal }));
  }

  const meta = catalogoReportes.find(item => item.tipo === "situacion-comparativa")!;
  return {
    tipo: "situacion-comparativa", titulo: meta.titulo, descripcion: meta.descripcion,
    periodo: Number(actual.periodo.slice(0, 4)), periodoComparativo: anterior ? Number(anterior.periodo.slice(0, 4)) : undefined,
    periodoFuente: actual.periodo, periodoComparativoFuente: anterior?.periodo,
    moneda: "NIO", fuente: `Estados de Situación Financiera ${actual.periodo} y ${anterior?.periodo ?? etiquetaComparativa}`,
    columnas: ["Concepto", etiqueta, etiquetaComparativa, "Variación"], filas, generadoEn: new Date().toISOString(),
  };
}

const redondearCentavos = (valor: number) => Math.round((valor + Number.EPSILON) * 100) / 100;

/** Construye el formato anual oficial a partir de dos cierres al 31 de diciembre. */
export function reporteCambioPatrimonioDesdeSituaciones(actual: SituacionPeriodo, anterior: SituacionPeriodo): ReporteFinanciero {
  const anioActual = Number(actual.periodo.slice(0, 4));
  const anioAnterior = Number(anterior.periodo.slice(0, 4));
  const saldo = (periodo: SituacionPeriodo, ...conceptos: string[]) => redondearCentavos(saldoPorConcepto(periodo, ...conceptos));
  const patrimonioAnterior = saldo(anterior, "Patrimonio Iglesia Universal del Reino de Dios");
  const donadoAnterior = saldo(anterior, "Patrimonio Donado");
  const acumuladasAnterior = saldo(anterior, "Utilidades Acumuladas");
  const revaluacionAnterior = saldo(anterior, "Incremento o Decremento por Revaluacion de Activos");
  const utilidadAnterior = redondearCentavos(totalExcedentes(anterior));
  const impuestoAnterior = -saldo(anterior, "PAGO MINIMO DEFINITIVO");
  const utilidadActual = redondearCentavos(totalExcedentes(actual));

  const componentesApertura = [patrimonioAnterior, donadoAnterior, acumuladasAnterior, revaluacionAnterior, utilidadAnterior];
  const apertura = [...componentesApertura, redondearCentavos(sumar(componentesApertura))];
  const traslado = [0, 0, utilidadAnterior, 0, -utilidadAnterior, 0];
  const impuesto = [0, 0, impuestoAnterior, 0, 0, impuestoAnterior];
  const resultado = [0, 0, 0, 0, utilidadActual, utilidadActual];
  const totales = apertura.map((valor, indice) => redondearCentavos(valor + traslado[indice] + impuesto[indice] + resultado[indice]));
  const esperados = [
    saldo(actual, "Patrimonio Iglesia Universal del Reino de Dios"),
    saldo(actual, "Patrimonio Donado"),
    saldo(actual, "Utilidades Acumuladas"),
    saldo(actual, "Incremento o Decremento por Revaluacion de Activos"),
    utilidadActual,
    saldo(actual, "Total PATRIMONIO"),
  ];
  const conceptosValidacion = ["Patrimonio", "Patrimonio donado", "Utilidades acumuladas", "Revaluación de activos", "Utilidad del ejercicio", "Total patrimonio"];
  const diferencias = conceptosValidacion.map((concepto, indice) => ({
    concepto,
    calculado: totales[indice],
    estadoFinanciero: esperados[indice],
    diferencia: redondearCentavos(totales[indice] - esperados[indice]),
  }));
  const filas: FilaReporte[] = [
    { concepto: `Saldos al 31/12/${anioAnterior}`, actual: apertura[0], valores: apertura },
    { concepto: `Traslado a utilidades acumuladas/${anioAnterior}`, actual: traslado[0], valores: traslado },
    { concepto: `Pago de Impuesto IR ${anioAnterior}`, actual: impuesto[0], valores: impuesto },
    { concepto: `Utilidades del Ejercicio ${anioActual}`, actual: resultado[0], valores: resultado },
    { concepto: "Totales C$", actual: totales[0], valores: totales, esTotal: true },
  ];
  const meta = catalogoReportes.find(item => item.tipo === "cambio-patrimonio")!;
  return {
    tipo: "cambio-patrimonio", titulo: meta.titulo, descripcion: meta.descripcion,
    periodo: anioActual, periodoComparativo: anioAnterior,
    periodoFuente: actual.periodo, periodoComparativoFuente: anterior.periodo,
    moneda: "NIO", fuente: `Estados de Situación Financiera al 31/12/${anioActual} y 31/12/${anioAnterior}`,
    columnas: ["Descripción", "Patrimonio", "Patrimonio donado", "Utilidades acumuladas", "Incremento o decremento por revaluación de activo", "Utilidad ejercicio", "Total patrimonio"],
    filas, validacion: { conciliado: diferencias.every(item => Math.abs(item.diferencia) < 0.01), diferencias }, generadoEn: new Date().toISOString(),
  };
}

function esCuentaDetalle(fila: BalanzaPeriodo["filas"][number], filas: BalanzaPeriodo["filas"]) {
  return !filas.some(otra => otra.codigo !== fila.codigo && otra.codigo.startsWith(fila.codigo.replace(/0+$/, "")));
}

function filasDetalle(filas: BalanzaPeriodo["filas"]) {
  return filas.filter(fila => esCuentaDetalle(fila, filas));
}

function totalClase(filas: BalanzaPeriodo["filas"], clase: string) {
  const prefijo = { activo: "1", pasivo: "2", patrimonio: "3", ingreso: "4", gasto: "5" }[clase];
  if (!prefijo) return 0;
  const cuentaMayor = filas.find(fila => fila.codigo === `${prefijo}0000000`);
  if (cuentaMayor) return cuentaMayor.saldo;
  return filasDetalle(filas).filter(fila => claseCuenta(fila.codigo) === clase).reduce((total, fila) => total + fila.saldo, 0);
}

const esSaldoDeudor = (codigo: string) => ["activo", "gasto", "otra"].includes(claseCuenta(codigo));

/** Consolida las balanzas mensuales del año sin sumar saldos finales entre meses. */
export function reporteBalanzaAnualDesdeMeses(periodos: BalanzaPeriodo[], anio: number): ReporteFinanciero {
  const ordenados = [...periodos].filter(item => item.periodo.startsWith(`${anio}-`)).sort((a, b) => a.periodo.localeCompare(b.periodo));
  const enero = ordenados.find(item => item.periodo === `${anio}-01`);
  if (!enero) throw new Error(`No hay balanza de enero ${anio}; se necesita para obtener el saldo inicial anual`);
  const ultimoMes = Number(ordenados.at(-1)!.periodo.slice(5, 7));
  const mesesDisponibles = new Set(ordenados.map(item => item.periodo));
  const mesesFaltantes = Array.from({ length: ultimoMes }, (_, indice) => `${anio}-${String(indice + 1).padStart(2, "0")}`)
    .filter(periodo => !mesesDisponibles.has(periodo));
  if (mesesFaltantes.length) throw new Error(`Faltan balanzas mensuales para completar el período anual: ${mesesFaltantes.join(", ")}`);

  const ordenCodigos: string[] = [];
  const cuentas = new Map<string, { concepto: string; saldoInicial: number; debe: number; haber: number }>();
  for (const periodo of ordenados) {
    for (const fila of periodo.filas) {
      if (!cuentas.has(fila.codigo)) {
        ordenCodigos.push(fila.codigo);
        cuentas.set(fila.codigo, { concepto: fila.concepto, saldoInicial: 0, debe: 0, haber: 0 });
      }
      const cuenta = cuentas.get(fila.codigo)!;
      cuenta.concepto = fila.concepto || cuenta.concepto;
      cuenta.debe += fila.debe;
      cuenta.haber += fila.haber;
      if (periodo.periodo === `${anio}-01`) {
        cuenta.saldoInicial = esSaldoDeudor(fila.codigo)
          ? fila.saldo - fila.debe + fila.haber
          : fila.saldo - fila.haber + fila.debe;
      }
    }
  }

  const filas: FilaReporte[] = ordenCodigos.map(codigo => {
    const cuenta = cuentas.get(codigo)!;
    const deudora = esSaldoDeudor(codigo);
    const saldoFinal = deudora
      ? cuenta.saldoInicial + cuenta.debe - cuenta.haber
      : cuenta.saldoInicial + cuenta.haber - cuenta.debe;
    const valores = deudora
      ? [cuenta.saldoInicial, 0, cuenta.debe, cuenta.haber, saldoFinal, 0]
      : [0, cuenta.saldoInicial, cuenta.debe, cuenta.haber, 0, saldoFinal];
    const valoresRedondeados = valores.map(valor => ceroLimpio(redondearCentavos(valor)));
    return { codigo, concepto: cuenta.concepto, actual: redondearCentavos(saldoFinal), valores: valoresRedondeados };
  });

  const mayores = filas.filter(fila => /^[1-5]0{7}$/.test(fila.codigo ?? ""));
  const baseTotales = mayores.length ? mayores : filasDetalle(ordenados.at(-1)?.filas ?? []).map(detalle => filas.find(fila => fila.codigo === detalle.codigo)!).filter(Boolean);
  const totales = Array.from({ length: 6 }, (_, indice) => redondearCentavos(baseTotales.reduce((total, fila) => total + (fila.valores?.[indice] ?? 0), 0)));
  filas.push({ concepto: "Saldos", actual: totales[4], valores: totales, esTotal: true });

  const meta = catalogoReportes.find(item => item.tipo === "balanza-anual")!;
  return {
    tipo: "balanza-anual", titulo: meta.titulo, descripcion: meta.descripcion,
    periodo: anio, periodoComparativo: anio - 1,
    periodoFuente: ordenados.at(-1)!.periodo,
    moneda: "NIO", fuente: `Balanzas mensuales ${ordenados[0].periodo} a ${ordenados.at(-1)!.periodo}`,
    columnas: ["Cuenta", `Debe ${anio - 1}`, `Haber ${anio - 1}`, `Debe ${anio}`, `Haber ${anio}`, `Debe acumulado ${anio}`, `Haber acumulado ${anio}`],
    filas, generadoEn: new Date().toISOString(),
  };
}

/** Compara el Saldo Final de dos Estados de Resultado Integral importados. */
export function reporteResultadoComparativoDesdeEstados(actual: EstadoResultadoPeriodo, anterior: EstadoResultadoPeriodo, etiqueta: string, etiquetaComparativa: string): ReporteFinanciero {
  const filasAnteriores = new Map<string, EstadoResultadoPeriodo["filas"]>();
  for (const fila of anterior.filas) {
    const clave = claveConcepto(fila.concepto);
    filasAnteriores.set(clave, [...(filasAnteriores.get(clave) ?? []), fila]);
  }
  const filas = actual.filas.map(fila => {
    const clave = claveConcepto(fila.concepto);
    const coincidencias = filasAnteriores.get(clave) ?? [];
    const filaAnterior = coincidencias.shift();
    if (coincidencias.length) filasAnteriores.set(clave, coincidencias); else filasAnteriores.delete(clave);
    return filaComparativa(fila.concepto, fila.saldoFinal, filaAnterior?.saldoFinal ?? 0, { esTotal: fila.esTotal || filaAnterior?.esTotal });
  });
  for (const pendientes of filasAnteriores.values()) {
    for (const fila of pendientes) filas.push(filaComparativa(fila.concepto, 0, fila.saldoFinal, { esTotal: fila.esTotal }));
  }
  const meta = catalogoReportes.find(item => item.tipo === "resultado-comparativo")!;
  return {
    tipo: "resultado-comparativo", titulo: meta.titulo, descripcion: meta.descripcion,
    periodo: Number(actual.periodo.slice(0, 4)), periodoComparativo: Number(anterior.periodo.slice(0, 4)),
    periodoFuente: actual.periodo, periodoComparativoFuente: anterior.periodo,
    moneda: "NIO", fuente: `Estados de Resultado Integral ${actual.periodo} y ${anterior.periodo}`,
    columnas: ["Concepto", etiqueta, etiquetaComparativa, "Variación"], filas, generadoEn: new Date().toISOString(),
  };
}

export function reporteBalanza(tipo: TipoReporte, actual: BalanzaPeriodo, anterior: BalanzaPeriodo | null, etiqueta: string, etiquetaComparativa: string): ReporteFinanciero {
  const meta = catalogoReportes.find(item => item.tipo === tipo)!;
  if (tipo === "balanza-anual") throw new Error("La balanza anual requiere consolidar las balanzas mensuales");

  const anteriores = new Map((anterior?.filas ?? []).map(fila => [fila.codigo, fila]));
  const clases = tipo === "resultado-comparativo" ? ["ingreso", "gasto"] : ["patrimonio"];
  const detalleActual = filasDetalle(actual.filas);
  const filas = detalleActual
    .filter(fila => clases.includes(claseCuenta(fila.codigo)))
    .map(fila => {
      const saldoAnterior = anteriores.get(fila.codigo)?.saldo ?? 0;
      return filaComparativa(fila.concepto, fila.saldo, saldoAnterior, { codigo: fila.codigo });
    });

  for (const clase of clases) {
    const actuales = totalClase(actual.filas, clase);
    const previos = totalClase(anterior?.filas ?? [], clase);
    filas.push(filaComparativa(`Total ${clase}`, actuales, previos, { esTotal: true }));
  }

  return { tipo, titulo: meta.titulo, descripcion: meta.descripcion, periodo: Number(actual.periodo.slice(0,4)), periodoComparativo: anterior ? Number(anterior.periodo.slice(0,4)) : undefined, moneda: "NIO", fuente: `Balanza importada ${actual.periodo}`, columnas: ["Concepto", etiqueta, etiquetaComparativa, "Variación"], filas, generadoEn: new Date().toISOString() };
}

export async function generarReportePorPeriodoDesdeDb(db: Db, tipo: TipoReporte, granularidad: Granularidad, periodo: string, comparar: string): Promise<ReporteFinanciero & { granularidad: Granularidad; periodoEtiqueta: string; comparativoEtiqueta: string }> {
  if (tipo === "minutas") throw new Error("El reporte de minutas utiliza filtros de iglesia y rango de fechas");
  const actualDatos = datosPeriodo(granularidad, periodo), anteriorDatos = datosPeriodo(granularidad, comparar);
  if (tipo === "balanza-anual") {
    const balanzas = await obtenerBalanzasAnio(db, actualDatos.anio);
    if (!balanzas.length) throw new Error(`No hay balanzas mensuales importadas para ${actualDatos.anio}`);
    const reporte = reporteBalanzaAnualDesdeMeses(balanzas, actualDatos.anio);
    return { ...reporte, granularidad: "anio", periodoEtiqueta: String(actualDatos.anio), comparativoEtiqueta: String(actualDatos.anio - 1) };
  }
  if (tipo === "resultado-comparativo") {
    const periodoActual = periodoEstadoResultado(granularidad, periodo);
    const periodoAnterior = periodoEstadoResultado(granularidad, comparar);
    const actual = await obtenerEstadoResultado(db, periodoActual);
    if (!actual) throw new Error(`No hay Estado de Resultado Integral importado para ${periodoActual}`);
    const anterior = await obtenerEstadoResultado(db, periodoAnterior);
    if (!anterior) throw new Error(`No hay Estado de Resultado Integral importado para el período comparativo ${periodoAnterior}`);
    const reporte = reporteResultadoComparativoDesdeEstados(actual, anterior, actualDatos.etiqueta, anteriorDatos.etiqueta);
    return { ...reporte, granularidad, periodoEtiqueta: actualDatos.etiqueta, comparativoEtiqueta: anteriorDatos.etiqueta };
  }
  if (tipo === "flujo-efectivo" || tipo === "flujo-efectivo-directo" || tipo === "situacion-comparativa" || tipo === "cambio-patrimonio") {
    const esCambioPatrimonio = tipo === "cambio-patrimonio";
    const periodoActual = esCambioPatrimonio ? `${periodo.slice(0, 4)}-12` : periodoBalanza(granularidad, periodo);
    const periodoAnterior = esCambioPatrimonio ? `${comparar.slice(0, 4)}-12` : periodoBalanza(granularidad, comparar);
    const actual = await obtenerSituacionFinanciera(db, periodoActual);
    if (!actual) throw new Error(`No hay Estado de Situación Financiera importado para ${periodoActual}`);
    const anterior = await obtenerSituacionFinanciera(db, periodoAnterior);
    if (!anterior) throw new Error(`No hay Estado de Situación Financiera importado para el período comparativo ${periodoAnterior}`);
    const balanza = tipo === "flujo-efectivo-directo" ? await obtenerBalanza(db, periodoBalanza(granularidad, periodo)) : null;
    if (tipo === "flujo-efectivo-directo" && !balanza) throw new Error(`No hay balanza importada para ${periodoBalanza(granularidad, periodo)}`);
    const reporte = tipo === "flujo-efectivo"
      ? reporteFlujoDesdeSituaciones(actual, anterior, actualDatos.etiqueta, anteriorDatos.etiqueta)
      : tipo === "flujo-efectivo-directo"
        ? reporteFlujoDirectoDesdeFuentes(actual, anterior, balanza!, actualDatos.etiqueta)
      : tipo === "situacion-comparativa"
        ? reporteSituacionComparativaDesdeSituaciones(actual, anterior, actualDatos.etiqueta, anteriorDatos.etiqueta)
        : reporteCambioPatrimonioDesdeSituaciones(actual, anterior);
    return { ...reporte, granularidad: esCambioPatrimonio ? "anio" : granularidad, periodoEtiqueta: esCambioPatrimonio ? String(reporte.periodo) : actualDatos.etiqueta, comparativoEtiqueta: esCambioPatrimonio ? String(reporte.periodoComparativo) : anteriorDatos.etiqueta };
  }
  const actual = await obtenerBalanza(db, periodoBalanza(granularidad, periodo));
  if (!actual) throw new Error(`No hay balanza importada para ${periodoBalanza(granularidad, periodo)}`);
  const anterior = await obtenerBalanza(db, periodoBalanza(granularidad, comparar));
  return { ...reporteBalanza(tipo, actual, anterior, actualDatos.etiqueta, anteriorDatos.etiqueta), granularidad, periodoEtiqueta: actualDatos.etiqueta, comparativoEtiqueta: anteriorDatos.etiqueta };
}

export function reporteCsv(reporte:ReporteFinanciero):string {
  const escape=(value:string|number|undefined)=>`"${String(value??"").replaceAll('"','""')}"`;
  const rows=[reporte.columnas.map(escape).join(","),...reporte.filas.map(f=>[f.codigo?`${f.codigo} · ${f.concepto}`:f.concepto,...(f.valores ?? [f.actual,f.anterior,f.variacion])].slice(0,reporte.columnas.length).map(escape).join(","))];
  return `\uFEFF${rows.join("\n")}`;
}
