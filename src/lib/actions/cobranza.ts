"use server";

import { prisma } from "@/lib/prisma";
import { auth } from "@/auth";
import { requireAdminSession } from "@/lib/auth-guard";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { EstadoContrato, EstadoPago, MetodoPago, MonedaTransaccion, Prisma, TasaReferenciaBcv, TransaccionPago } from "@prisma/client";
import { eliminarArchivosUploadThing } from "@/lib/uploadthing-server";
import { getPropiedadesOpciones } from "./propiedades";
import { getTasaBcvOficial, getTasaBcvPorFecha, obtenerFechaHoyVenezuela, resolverTasaSegunReferencia } from "@/lib/bcv";
import type { PagoItem, EstadisticasCobranza } from "@/app/admin/cobranza/types";
import { enviarNotificacionPagoConfirmadoInquilino } from "@/lib/email-templates/notificacion-pago-confirmado";
import { enviarNotificacionPagoRechazadoInquilino } from "@/lib/email-templates/notificacion-pago-rechazado";
import { enviarNotificacionAvisoMora } from "@/lib/email-templates/notificacion-aviso-mora";
import { enviarNotificacionServiciosImpagos } from "@/lib/email-templates/notificacion-servicios-impagos";
import { generarReciboPdfBuffer } from "@/lib/pdf/recibo-server";

/**
 * Ejecuta tareas asíncronas no críticas (como envío de correos SMTP) en segundo plano
 * garantizando que la Server Action responda al cliente en milisegundos sin bloqueos.
 */
function ejecutarEnSegundoPlano(tarea: () => Promise<unknown>) {
  try {
    after(async () => {
      try {
        await tarea();
      } catch (err) {
        console.error("Error en tarea de segundo plano:", err);
      }
    });
  } catch {
    tarea().catch((err) => {
      console.error("Error en tarea de segundo plano (fallback):", err);
    });
  }
}

const PAGE_SIZE = 20;

// Esquema de validación para asentar un pago
const registrarPagoSchema = z.object({
  pagoId: z.string().min(1, "El identificador del cobro es requerido"),
  montoPagado: z.coerce.number().positive("El monto pagado debe ser mayor a 0"),
  fechaPago: z.string().min(1, "La fecha de pago es requerida"),
  metodoPago: z.nativeEnum(MetodoPago),
  monedaOriginal: z.nativeEnum(MonedaTransaccion).optional().nullable(),
  montoOriginal: z.coerce.number().positive().optional().nullable(),
  montoBs: z.coerce.number().positive().optional().nullable(),
  tasaBcv: z.coerce.number().positive().optional().nullable(),
  tasaDolarBcvDia: z.coerce.number().positive().optional().nullable(),
  referencia: z.string().optional().nullable(),
  comprobanteUrl: z.string().optional().nullable().or(z.literal("")),
  notas: z.string().optional().nullable(),
});

export type RegistrarPagoInput = z.infer<typeof registrarPagoSchema>;

// Proyección completa solo para el modal de ficha detallada
const PAGO_SELECT = {
  id: true,
  contratoId: true,
  periodoMes: true,
  periodoAno: true,
  montoEsperado: true,
  montoPagado: true,
  monedaOriginal: true,
  montoOriginal: true,
  montoBs: true,
  tasaBcv: true,
  tasaReferenciaUsada: true,
  tasaDolarBcvDia: true,
  montoUsdFinanzas: true,
  fechaVencimiento: true,
  fechaPago: true,
  metodoPago: true,
  referencia: true,
  comprobanteUrl: true,
  estado: true,
  notas: true,
  // Control de Servicios Públicos (Fase 27)
  luzSolvente: true,
  luzNumeroFactura: true,
  luzComprobanteUrl: true,
  aguaSolvente: true,
  aguaNumeroFactura: true,
  aguaComprobanteUrl: true,
  serviciosObservaciones: true,
  fechaRevisionServicios: true,
  createdAt: true,
  updatedAt: true,
  transacciones: {
    select: {
      id: true,
      pagoId: true,
      monto: true,
      monedaOriginal: true,
      montoOriginal: true,
      montoBs: true,
      tasaBcv: true,
      tasaReferenciaUsada: true,
      tasaDolarBcvDia: true,
      montoUsdFinanzas: true,
      fechaPago: true,
      metodoPago: true,
      referencia: true,
      comprobanteUrl: true,
      notas: true,
      createdAt: true,
    },
    orderBy: {
      fechaPago: "asc" as const,
    },
  },
  contrato: {
    select: {
      id: true,
      codigo: true,
      diaCobro: true,
      moneda: true,
      tasaReferenciaBcv: true,
      fechaInicio: true,
      fechaFin: true,
      montoAlquiler: true,
      depositoGarantia: true,
      estado: true,
      documentoUrl: true,
      notas: true,
      unidad: {
        select: {
          id: true,
          codigo: true,
          tipo: true,
          piso: true,
          areaMt2: true,
          precioAlquiler: true,
          tasaReferenciaBcv: true,
          descripcion: true,
          imagenes: true,
          propiedad: {
            select: {
              id: true,
              nombre: true,
              tipo: true,
              direccion: true,
              ciudad: true,
              propietario: true,
              telefonoContacto: true,
            },
          },
        },
      },
      inquilino: {
        select: {
          id: true,
          nombre: true,
          apellido: true,
          tipoPersona: true,
          documentoIdentidad: true,
          telefono: true,
          telefonoSecundario: true,
          email: true,
          direccion: true,
          usuario: {
            select: {
              email: true,
            },
          },
        },
      },
    },
  },
};

// Proyección completa unificada para el listado de tarjetas y apertura instantánea de la ficha
const PAGO_LIST_SELECT = PAGO_SELECT;

// Helper para serializar fechas ISO e inyectar anteriorImpago si aplica
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function serializePagoItem(
  p: any,
  anteriorImpagoOverride?: { mes: number; ano: number; saldo: number } | null
): PagoItem {
  return {
    id: p.id,
    contratoId: p.contratoId,
    periodoMes: p.periodoMes,
    periodoAno: p.periodoAno,
    montoEsperado: p.montoEsperado,
    montoPagado: p.montoPagado,
    monedaOriginal: p.monedaOriginal,
    montoOriginal: p.montoOriginal,
    montoBs: p.montoBs,
    tasaBcv: p.tasaBcv,
    tasaReferenciaUsada: p.tasaReferenciaUsada ?? null,
    tasaDolarBcvDia: p.tasaDolarBcvDia ?? null,
    montoUsdFinanzas: p.montoUsdFinanzas ?? null,
    fechaVencimiento: p.fechaVencimiento.toISOString(),
    fechaPago: p.fechaPago ? p.fechaPago.toISOString() : null,
    metodoPago: p.metodoPago,
    referencia: p.referencia,
    comprobanteUrl: p.comprobanteUrl,
    estado: p.estado,
    notas: p.notas,
    // Control de Servicios Públicos (Fase 27)
    luzSolvente: Boolean(p.luzSolvente),
    luzNumeroFactura: p.luzNumeroFactura || null,
    luzComprobanteUrl: p.luzComprobanteUrl || null,
    aguaSolvente: Boolean(p.aguaSolvente),
    aguaNumeroFactura: p.aguaNumeroFactura || null,
    aguaComprobanteUrl: p.aguaComprobanteUrl || null,
    serviciosObservaciones: p.serviciosObservaciones || null,
    fechaRevisionServicios: p.fechaRevisionServicios ? p.fechaRevisionServicios.toISOString() : null,
    anteriorImpago: anteriorImpagoOverride !== undefined ? anteriorImpagoOverride : (p.anteriorImpago || null),
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
    transacciones: p.transacciones
      ? p.transacciones.map((t: any) => ({
          id: t.id,
          pagoId: t.pagoId,
          monto: t.monto,
          monedaOriginal: t.monedaOriginal,
          montoOriginal: t.montoOriginal,
          montoBs: t.montoBs,
          tasaBcv: t.tasaBcv,
          tasaReferenciaUsada: t.tasaReferenciaUsada ?? null,
          tasaDolarBcvDia: t.tasaDolarBcvDia ?? null,
          montoUsdFinanzas: t.montoUsdFinanzas ?? null,
          fechaPago: t.fechaPago.toISOString(),
          metodoPago: t.metodoPago,
          referencia: t.referencia,
          comprobanteUrl: t.comprobanteUrl,
          notas: t.notas,
          createdAt: t.createdAt.toISOString(),
        }))
      : [],
    contrato: {
      ...p.contrato,
      fechaInicio: p.contrato.fechaInicio ? p.contrato.fechaInicio.toISOString() : undefined,
      fechaFin: p.contrato.fechaFin ? p.contrato.fechaFin.toISOString() : undefined,
    },
  };
}

/**
 * Limpia encabezados `Pago` no liquidados cuyo `comprobanteUrl` ya corresponde a un abono
 * asentado en `transacciones_pago`, evitando que reaparezcan como "Por Confirmar".
 */
async function sanearComprobantesYaAsentados(): Promise<number> {
  return await prisma.$executeRaw`
    UPDATE pagos p
    SET "comprobanteUrl" = NULL
    WHERE p.estado != 'PAGADO'
      AND p."comprobanteUrl" IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM transacciones_pago tp
        WHERE tp."pagoId" = p.id
          AND tp."comprobanteUrl" = p."comprobanteUrl"
      )
  `;
}

// Sincroniza bajo demanda las cuotas del mes y actualiza estados vencidos
export async function sincronizarCuotasMes(mes: number, ano: number) {
  try {
    const ahora = new Date();
    const [anoActual, mesActual] = obtenerFechaHoyVenezuela().split("-").map(Number);

    let maxMes = mesActual + 1;
    let maxAno = anoActual;
    while (maxMes > 12) {
      maxMes -= 12;
      maxAno += 1;
    }

    // Regla de Negocio (Fase 24): Tope máximo absoluto del calendario: mesActual + 1
    // Ningún contrato puede tener cuotas más allá de 1 mes por encima del mes calendario actual
    const esFuturoLejano = ano > maxAno || (ano === maxAno && mes > maxMes);
    if (esFuturoLejano) {
      return { success: true, generados: 0, actualizados: 0 };
    }

    const esPeriodoFuturo = ano > anoActual || (ano === anoActual && mes > mesActual);

    const inicioMes = new Date(Date.UTC(ano, mes - 1, 1, 0, 0, 0, 0));
    const finMes = new Date(Date.UTC(ano, mes, 0, 23, 59, 59, 999));
    const ultimoDiaMes = finMes.getUTCDate();

    // Contratos que estuvieron vigentes en este mes calendario
    // Únicamente contratos activos o por vencer generan cuotas mensuales a partir de su fecha de corte de cobranza
    const contratosVigentes = await prisma.contrato.findMany({
      where: {
        fechaFin: { gte: inicioMes },
        OR: [
          { fechaInicioCobranza: null, fechaInicio: { lte: finMes } },
          { fechaInicioCobranza: { not: null, lte: finMes } },
        ],
        estado: {
          in: [EstadoContrato.ACTIVO, EstadoContrato.POR_VENCER],
        },
      },
      select: {
        id: true,
        diaCobro: true,
        montoAlquiler: true,
        fechaInicio: true,
        fechaInicioCobranza: true,
      },
    });

    if (contratosVigentes.length === 0) {
      return { success: true, generados: 0, actualizados: 0 };
    }

    const contratoIds = contratosVigentes.map((c) => c.id);

    // Obtener pagos existentes para este mes y año con montoEsperado y montoPagado
    const pagosExistentes = await prisma.pago.findMany({
      where: {
        contratoId: { in: contratoIds },
        periodoMes: mes,
        periodoAno: ano,
      },
      select: {
        id: true,
        contratoId: true,
        estado: true,
        fechaVencimiento: true,
        montoEsperado: true,
        montoPagado: true,
        comprobanteUrl: true,
      },
    });

    const mapaPagosExistentes = new Map(pagosExistentes.map((p) => [p.contratoId, p]));

    // Regla de Negocio (Fase 24: Correlatividad Estricta y Adelanto de Cuotas):
    // Si el período es futuro, un contrato SOLO puede tener cuota en (mes, ano) si:
    // 1. No tiene NINGUNA cuota anterior impaga.
    // 2. Y si el contrato ya estaba activo en el mes previo (mes - 1), dicho mes DEBE estar PAGADO.
    const contratosNoElegiblesFuturo = new Set<string>();

    if (esPeriodoFuturo) {
      const prevMes = mes === 1 ? 12 : mes - 1;
      const prevAno = mes === 1 ? ano - 1 : ano;

      // 1. Contratos con cualquier cuota anterior no pagada
      const anterioresImpagos = await prisma.pago.findMany({
        where: {
          contratoId: { in: contratoIds },
          estado: { not: EstadoPago.PAGADO },
          OR: [
            { periodoAno: { lt: ano } },
            { periodoAno: ano, periodoMes: { lt: mes } },
          ],
        },
        select: { contratoId: true },
      });
      anterioresImpagos.forEach((p) => contratosNoElegiblesFuturo.add(p.contratoId));

      // 2. Contratos cuyo mes inmediato anterior NO fue pagado
      const pagosMesAnterior = await prisma.pago.findMany({
        where: {
          contratoId: { in: contratoIds },
          periodoMes: prevMes,
          periodoAno: prevAno,
          estado: EstadoPago.PAGADO,
        },
        select: { contratoId: true },
      });
      const contratosConMesAnteriorPagado = new Set(pagosMesAnterior.map((p) => p.contratoId));

      for (const c of contratosVigentes) {
        const finMesPrev = new Date(Date.UTC(prevAno, prevMes, 0, 23, 59, 59, 999));
        const fechaEfectivaInicio = c.fechaInicioCobranza ?? c.fechaInicio;
        if (fechaEfectivaInicio <= finMesPrev && !contratosConMesAnteriorPagado.has(c.id)) {
          contratosNoElegiblesFuturo.add(c.id);
        }
      }
    }

    const nuevosPagos = [];
    const pagosParaVencer: string[] = [];
    const pagosParaActualizar: Array<{
      id: string;
      montoEsperado: number;
      fechaVencimiento: Date;
      estado: EstadoPago;
    }> = [];
    const pagosParaEliminar: string[] = [];

    for (const contrato of contratosVigentes) {
      const diaEfectivo = Math.min(contrato.diaCobro, ultimoDiaMes);
      const fechaVencimiento = new Date(Date.UTC(ano, mes - 1, diaEfectivo, 23, 59, 59, 999));
      const pagoActual = mapaPagosExistentes.get(contrato.id);

      // Si es período futuro y el contrato no es elegible:
      if (esPeriodoFuturo && contratosNoElegiblesFuturo.has(contrato.id)) {
        // Si existe una cuota prematura vacía (sin abonos ni comprobante), eliminarla para sanear la DB
        if (
          pagoActual &&
          pagoActual.montoPagado === 0 &&
          !pagoActual.comprobanteUrl &&
          pagoActual.estado !== EstadoPago.PAGADO
        ) {
          pagosParaEliminar.push(pagoActual.id);
        }
        continue;
      }

      if (!pagoActual) {
        const esVencido = ahora > fechaVencimiento;
        nuevosPagos.push({
          contratoId: contrato.id,
          periodoMes: mes,
          periodoAno: ano,
          montoEsperado: contrato.montoAlquiler,
          montoPagado: 0,
          fechaVencimiento,
          estado: esVencido ? EstadoPago.VENCIDO : EstadoPago.PENDIENTE,
        });
      } else if (pagoActual.montoPagado === 0 && pagoActual.estado !== EstadoPago.PAGADO) {
        // Cuota existente no pagada: mantener sincronizada si el canon o día de cobro cambió
        const esVencido = ahora > fechaVencimiento;
        const requiereActualizacion =
          pagoActual.montoEsperado !== contrato.montoAlquiler ||
          pagoActual.fechaVencimiento.getTime() !== fechaVencimiento.getTime() ||
          (pagoActual.estado === EstadoPago.PENDIENTE && esVencido);

        if (requiereActualizacion) {
          pagosParaActualizar.push({
            id: pagoActual.id,
            montoEsperado: contrato.montoAlquiler,
            fechaVencimiento,
            estado: esVencido ? EstadoPago.VENCIDO : EstadoPago.PENDIENTE,
          });
        }
      } else if (pagoActual.estado === EstadoPago.PENDIENTE && ahora > pagoActual.fechaVencimiento) {
        pagosParaVencer.push(pagoActual.id);
      }
    }

    // Sanear cuotas futuras prematuras si existen
    if (pagosParaEliminar.length > 0) {
      await prisma.pago.deleteMany({
        where: { id: { in: pagosParaEliminar } },
      });
    }

    // Creación en lote de cuotas faltantes elegibles
    let generados = 0;
    if (nuevosPagos.length > 0) {
      const resCreate = await prisma.pago.createMany({
        data: nuevosPagos,
        skipDuplicates: true,
      });
      generados = resCreate.count;
    }

    // Actualización de cuotas pendientes cuyo canon o día cambió
    let actualizados = 0;
    if (pagosParaActualizar.length > 0) {
      await prisma.$transaction(
        pagosParaActualizar.map((item) =>
          prisma.pago.update({
            where: { id: item.id },
            data: {
              montoEsperado: item.montoEsperado,
              fechaVencimiento: item.fechaVencimiento,
              estado: item.estado,
            },
          })
        )
      );
      actualizados = pagosParaActualizar.length;
    }

    // Actualización a vencido de cuotas que pasaron la fecha de corte
    if (pagosParaVencer.length > 0) {
      await prisma.pago.updateMany({
        where: { id: { in: pagosParaVencer } },
        data: { estado: EstadoPago.VENCIDO },
      });
    }

    return {
      success: true,
      generados: nuevosPagos.length,
      actualizados: pagosParaVencer.length + pagosParaActualizar.length,
    };
  } catch (error) {
    console.error("Error al sincronizar cuotas del mes:", error);
    return { success: false, error: "No se pudieron sincronizar las cuotas del mes" };
  }
}

// Verifica de forma ligera si faltan cuotas por generar o pendientes por vencer en el período
async function periodoRequiereSincronizacion(
  mes: number,
  ano: number,
  mesActualCal: number,
  anoActualCal: number
): Promise<boolean> {
  let maxMes = mesActualCal + 1;
  let maxAno = anoActualCal;
  while (maxMes > 12) {
    maxMes -= 12;
    maxAno += 1;
  }

  if (ano > maxAno || (ano === maxAno && mes > maxMes)) {
    return false;
  }

  const inicioMes = new Date(Date.UTC(ano, mes - 1, 1, 0, 0, 0, 0));
  const finMes = new Date(Date.UTC(ano, mes, 0, 23, 59, 59, 999));
  const esPeriodoFuturo = ano > anoActualCal || (ano === anoActualCal && mes > mesActualCal);

  if (!esPeriodoFuturo) {
    const [faltantes, pendientesVencidos] = await Promise.all([
      prisma.$queryRaw<Array<{ faltan: number }>>`
        SELECT COUNT(c.id)::int AS faltan
        FROM contratos c
        WHERE c.estado IN ('ACTIVO', 'POR_VENCER')
          AND c."fechaFin" >= ${inicioMes}
          AND COALESCE(c."fechaInicioCobranza", c."fechaInicio") <= ${finMes}
          AND NOT EXISTS (
            SELECT 1 FROM pagos p
            WHERE p."contratoId" = c.id
              AND p."periodoMes" = ${mes}
              AND p."periodoAno" = ${ano}
          )
      `,
      prisma.pago.count({
        where: {
          periodoMes: mes,
          periodoAno: ano,
          estado: EstadoPago.PENDIENTE,
          fechaVencimiento: { lt: new Date() },
        },
      }),
    ]);

    return Number(faltantes[0]?.faltan ?? 0) > 0 || pendientesVencidos > 0;
  }

  const prevMes = mes === 1 ? 12 : mes - 1;
  const prevAno = mes === 1 ? ano - 1 : ano;
  const finMesPrev = new Date(Date.UTC(prevAno, prevMes, 0, 23, 59, 59, 999));

  const faltantesFuturo = await prisma.$queryRaw<Array<{ faltan: number }>>`
    SELECT COUNT(c.id)::int AS faltan
    FROM contratos c
    WHERE c.estado IN ('ACTIVO', 'POR_VENCER')
      AND c."fechaFin" >= ${inicioMes}
      AND COALESCE(c."fechaInicioCobranza", c."fechaInicio") <= ${finMes}
      AND NOT EXISTS (
        SELECT 1 FROM pagos p
        WHERE p."contratoId" = c.id
          AND p."periodoMes" = ${mes}
          AND p."periodoAno" = ${ano}
      )
      AND NOT EXISTS (
        SELECT 1 FROM pagos p
        WHERE p."contratoId" = c.id
          AND p.estado != 'PAGADO'
          AND (p."periodoAno" < ${ano} OR (p."periodoAno" = ${ano} AND p."periodoMes" < ${mes}))
      )
      AND (
        COALESCE(c."fechaInicioCobranza", c."fechaInicio") > ${finMesPrev}
        OR EXISTS (
          SELECT 1 FROM pagos p
          WHERE p."contratoId" = c.id
            AND p."periodoMes" = ${prevMes}
            AND p."periodoAno" = ${prevAno}
            AND p.estado = 'PAGADO'
        )
      )
  `;

  return Number(faltantesFuturo[0]?.faltan ?? 0) > 0;
}

// Conteo de pagos por inmueble delegado a PostgreSQL para evitar transferir objetos por red
async function obtenerConteoPagosPorPropiedad(mes: number, ano: number): Promise<Record<string, number>> {
  try {
    const rows = await prisma.$queryRaw<Array<{ propiedadId: string; count: number }>>`
      SELECT u."propiedadId", COUNT(p.id)::int as count
      FROM pagos p
      JOIN contratos c ON p."contratoId" = c.id
      JOIN unidades u ON c."unidadId" = u.id
      WHERE p."periodoMes" = ${mes} AND p."periodoAno" = ${ano}
      GROUP BY u."propiedadId"
    `;
    const conteo: Record<string, number> = {};
    for (const r of rows) {
      if (r.propiedadId) {
        conteo[r.propiedadId] = Number(r.count);
      }
    }
    return conteo;
  } catch (err) {
    console.error("Aviso al consultar agregadosPorPropiedad en SQL:", err);
    return {};
  }
}

/**
 * Consulta de cobranzas con filtros, orden y estadísticas
 */
export async function getPagosCobranza({
  mes,
  ano,
  propiedadId,
  estado,
  busqueda,
  pagina = 1,
  forzarSincronizacion = false,
  modoMorososHistoricos = false,
}: {
  mes: number;
  ano: number;
  propiedadId?: string;
  estado?: EstadoPago | "TODOS" | "POR_CONFIRMAR" | "MOROSOS_HISTORICOS";
  busqueda?: string;
  pagina?: number;
  forzarSincronizacion?: boolean;
  modoMorososHistoricos?: boolean;
}) {
  const authCheck = await requireAdminSession();
  if (!authCheck.ok) {
    return {
      success: false,
      error: authCheck.error,
      pagos: [],
      totalRegistros: 0,
      totalPaginas: 1,
      paginaActual: 1,
      estadisticas: {
        totalFacturado: 0,
        totalRecaudado: 0,
        totalPorCobrar: 0,
        totalEnMora: 0,
        cantidadTotal: 0,
        cantidadPagados: 0,
        cantidadPendientes: 0,
        cantidadVencidos: 0,
        cantidadParciales: 0,
        cantidadPorConfirmar: 0,
        cantidadPorConfirmarGlobal: 0,
        porcentajeRecaudado: 0,
      },
    };
  }

  try {
    // Fecha local en Venezuela (evita desajustes por desfase UTC a fin de mes)
    const hoyStr = obtenerFechaHoyVenezuela();
    const [anoActualCal, mesActualCal] = hoyStr.split("-").map(Number);

    // Sincronización automática si fue forzada o si faltan cuotas/vencimientos en el período consultado
    if (!modoMorososHistoricos && estado !== "MOROSOS_HISTORICOS" && estado !== "POR_CONFIRMAR") {
      if (forzarSincronizacion) {
        await sincronizarCuotasMes(mes, ano);
      } else {
        const requiereSync = await periodoRequiereSincronizacion(mes, ano, mesActualCal, anoActualCal);
        if (requiereSync) {
          await sincronizarCuotasMes(mes, ano);
        }
      }
    }

    // Condición de morosidad histórica respecto al mes actual calendario
    const condicionPeriodoPasado: Prisma.PagoWhereInput = {
      OR: [
        { periodoAno: { lt: anoActualCal } },
        { periodoAno: anoActualCal, periodoMes: { lt: mesActualCal } },
      ],
    };

    // Filtro base: o bien modo morosos historicos global, o bien periodo mes/ano regular
    const whereAnd: Prisma.PagoWhereInput[] = [];

    if (modoMorososHistoricos || estado === "MOROSOS_HISTORICOS") {
      whereAnd.push({
        estado: { not: EstadoPago.PAGADO },
        ...condicionPeriodoPasado,
      });
    } else if (estado === "POR_CONFIRMAR") {
      // Al filtrar por confirmar, traer todos los comprobantes pendientes sin restringir por mes/ano
      whereAnd.push({
        estado: { not: EstadoPago.PAGADO },
        comprobanteUrl: { not: null },
      });
    } else {
      whereAnd.push({ periodoMes: mes }, { periodoAno: ano });

      // Filtro por estado en modo mensual normal
      if (estado && estado !== "TODOS") {
        whereAnd.push({
          estado: estado as EstadoPago,
        });
      }
    }

    // Filtro por propiedad
    if (propiedadId && propiedadId !== "TODAS") {
      whereAnd.push({
        contrato: {
          unidad: {
            propiedadId: propiedadId,
          },
        },
      });
    }

    // Búsqueda textual por términos (soporta nombre + apellido juntos)
    if (busqueda && busqueda.trim().length > 0) {
      const terminos = busqueda.trim().split(/\s+/).filter(Boolean);
      for (const q of terminos) {
        whereAnd.push({
          OR: [
            { contrato: { inquilino: { nombre: { contains: q, mode: "insensitive" } } } },
            { contrato: { inquilino: { apellido: { contains: q, mode: "insensitive" } } } },
            { contrato: { inquilino: { documentoIdentidad: { contains: q, mode: "insensitive" } } } },
            { contrato: { unidad: { codigo: { contains: q, mode: "insensitive" } } } },
            { contrato: { codigo: { contains: q, mode: "insensitive" } } },
            { referencia: { contains: q, mode: "insensitive" } },
          ],
        });
      }
    }

    const where: Prisma.PagoWhereInput = { AND: whereAnd };

    // Consulta de todos los pagos del mes para conteos de selectores y estadísticas financieras
    const whereMesGlobal: Prisma.PagoWhereInput = {
      periodoMes: mes,
      periodoAno: ano,
    };

    const skip = (Math.max(1, pagina) - 1) * PAGE_SIZE;

    // Ejecución concurrente a Neon Cloud: listado ligero + agregados SQL nativos (sin traer todas las filas)
    let [
      totalRegistros,
      registros,
      agregadosPorEstado,
      agregadosPorPropiedad,
      cantidadPorConfirmarMes,
      cantidadPorConfirmarGlobal,
      morososHistoricosData,
    ] = await Promise.all([
      prisma.pago.count({ where }),
      prisma.pago.findMany({
        where,
        select: PAGO_LIST_SELECT,
        orderBy: (modoMorososHistoricos || estado === "MOROSOS_HISTORICOS" || estado === "POR_CONFIRMAR")
          ? [
              { periodoAno: "desc" },
              { periodoMes: "desc" },
              { estado: "asc" },
            ]
          : [
              { estado: "asc" },
              { fechaVencimiento: "asc" },
            ],
        skip,
        take: PAGE_SIZE,
      }),
      // Agregados de montos y conteos por estado para el mes — GROUP BY en la DB
      prisma.pago.groupBy({
        by: ["estado"],
        where: whereMesGlobal,
        _sum: { montoEsperado: true, montoPagado: true },
        _count: { id: true },
      }),
      // Conteo por propiedad para selector de filtro directamente en SQL (sin transferir filas completas por red)
      obtenerConteoPagosPorPropiedad(mes, ano),
      // Pagos reportados con comprobante pendientes de confirmación en el mes
      prisma.pago.count({
        where: {
          periodoMes: mes,
          periodoAno: ano,
          estado: { not: EstadoPago.PAGADO },
          comprobanteUrl: { not: null },
        },
      }),
      // Pagos reportados con comprobante pendientes de confirmación en cualquier periodo
      prisma.pago.count({
        where: {
          estado: { not: EstadoPago.PAGADO },
          comprobanteUrl: { not: null },
        },
      }),
      // Fase 25: Auditoría agregada de Morosidad Histórica en una sola tupla SQL nativa (Cero sobrecarga de red)
      prisma.$queryRaw<Array<{ total_mora: number; total_cuotas: number; total_inquilinos: number }>>`
        SELECT 
          COALESCE(SUM("montoEsperado" - "montoPagado"), 0)::float as total_mora,
          COUNT(id)::int as total_cuotas,
          COUNT(DISTINCT "contratoId")::int as total_inquilinos
        FROM pagos
        WHERE estado != 'PAGADO'
          AND (
            "periodoAno" < ${anoActualCal}
            OR ("periodoAno" = ${anoActualCal} AND "periodoMes" < ${mesActualCal})
          )
      `,
    ]);

    // Saneamiento automático de comprobantes parciales ya asentados en el Libro Mayor
    if (cantidadPorConfirmarGlobal > 0) {
      const saneados = await sanearComprobantesYaAsentados();
      if (saneados > 0) {
        if (estado === "POR_CONFIRMAR") {
          [
            totalRegistros,
            registros,
            cantidadPorConfirmarMes,
            cantidadPorConfirmarGlobal,
          ] = await Promise.all([
            prisma.pago.count({ where }),
            prisma.pago.findMany({
              where,
              select: PAGO_LIST_SELECT,
              orderBy: [
                { periodoAno: "desc" },
                { periodoMes: "desc" },
                { estado: "asc" },
              ],
              skip,
              take: PAGE_SIZE,
            }),
            prisma.pago.count({
              where: {
                periodoMes: mes,
                periodoAno: ano,
                estado: { not: EstadoPago.PAGADO },
                comprobanteUrl: { not: null },
              },
            }),
            prisma.pago.count({
              where: {
                estado: { not: EstadoPago.PAGADO },
                comprobanteUrl: { not: null },
              },
            }),
          ]);
        } else {
          registros = registros.map((r) => {
            if (
              r.estado !== EstadoPago.PAGADO &&
              r.comprobanteUrl &&
              r.transacciones.some((t) => t.comprobanteUrl === r.comprobanteUrl)
            ) {
              return { ...r, comprobanteUrl: null };
            }
            return r;
          });
          [cantidadPorConfirmarMes, cantidadPorConfirmarGlobal] = await Promise.all([
            prisma.pago.count({
              where: {
                periodoMes: mes,
                periodoAno: ano,
                estado: { not: EstadoPago.PAGADO },
                comprobanteUrl: { not: null },
              },
            }),
            prisma.pago.count({
              where: {
                estado: { not: EstadoPago.PAGADO },
                comprobanteUrl: { not: null },
              },
            }),
          ]);
        }
      }
    }

    const totalPaginas = Math.max(1, Math.ceil(totalRegistros / PAGE_SIZE));
    const paginaActual = Math.max(1, Math.min(pagina, totalPaginas));

    // Calcular estadísticas a partir de los agregados de la DB (sin iterar en Node.js)
    let totalFacturado = 0;
    let totalRecaudado = 0;
    let totalPorCobrar = 0;
    let totalEnMora = 0;
    let cantidadPagados = 0;
    let cantidadPendientes = 0;
    let cantidadVencidos = 0;
    let cantidadParciales = 0;
    let cantidadTotalFiltrada = 0;

    for (const grupo of agregadosPorEstado) {
      const count = grupo._count.id || 0;
      const sumEsperado = grupo._sum.montoEsperado || 0;
      const sumPagado = grupo._sum.montoPagado || 0;
      cantidadTotalFiltrada += count;
      totalFacturado += sumEsperado;
      totalRecaudado += sumPagado;

      if (grupo.estado === EstadoPago.PAGADO) {
        cantidadPagados += count;
      } else if (grupo.estado === EstadoPago.VENCIDO) {
        cantidadVencidos += count;
        totalEnMora += Math.max(0, sumEsperado - sumPagado);
      } else if (grupo.estado === EstadoPago.PENDIENTE) {
        cantidadPendientes += count;
        totalPorCobrar += Math.max(0, sumEsperado - sumPagado);
      } else if (grupo.estado === EstadoPago.PARCIAL) {
        cantidadParciales += count;
        totalPorCobrar += Math.max(0, sumEsperado - sumPagado);
      }
    }

    const porcentajeRecaudado =
      totalFacturado > 0 ? Number(((totalRecaudado / totalFacturado) * 100).toFixed(1)) : 0;

    // Métricas de morosidad histórica agregadas directamente desde el motor PostgreSQL
    const morosidadStats = morososHistoricosData?.[0] || { total_mora: 0, total_cuotas: 0, total_inquilinos: 0 };

    const estadisticas: EstadisticasCobranza = {
      totalFacturado: Number(totalFacturado.toFixed(2)),
      totalRecaudado: Number(totalRecaudado.toFixed(2)),
      totalPorCobrar: Number(totalPorCobrar.toFixed(2)),
      totalEnMora: Number(totalEnMora.toFixed(2)),
      cantidadTotal: cantidadTotalFiltrada,
      cantidadTotalGlobal: cantidadTotalFiltrada,
      cantidadPagados,
      cantidadPendientes,
      cantidadVencidos,
      cantidadParciales,
      cantidadPorConfirmar: cantidadPorConfirmarMes,
      cantidadPorConfirmarGlobal,
      porcentajeRecaudado,
      conteoPorPropiedad: agregadosPorPropiedad,
      morosidadHistoricaTotal: Number((morosidadStats.total_mora || 0).toFixed(2)),
      morosidadHistoricaCuotas: morosidadStats.total_cuotas || 0,
      morosidadHistoricaInquilinos: morosidadStats.total_inquilinos || 0,
    };

    // Detección de cuotas anteriores impagas para los contratos de la página (Fase 24: Imputación Secuencial)
    const contratoIds = Array.from(new Set(registros.map((r) => r.contratoId)));
    const cuotasAnterioresImpagas =
      contratoIds.length > 0
        ? await prisma.pago.findMany({
            where: {
              contratoId: { in: contratoIds },
              estado: { not: EstadoPago.PAGADO },
              OR: [
                { periodoAno: { lt: ano } },
                { periodoAno: ano, periodoMes: { lt: mes } },
              ],
            },
            select: {
              contratoId: true,
              periodoMes: true,
              periodoAno: true,
              montoEsperado: true,
              montoPagado: true,
            },
            orderBy: [
              { periodoAno: "asc" },
              { periodoMes: "asc" },
            ],
          })
        : [];

    const mapaAnterioresImpagas = new Map<string, { mes: number; ano: number; saldo: number }>();
    for (const c of cuotasAnterioresImpagas) {
      if (!mapaAnterioresImpagas.has(c.contratoId)) {
        mapaAnterioresImpagas.set(c.contratoId, {
          mes: c.periodoMes,
          ano: c.periodoAno,
          saldo: Number((c.montoEsperado - c.montoPagado).toFixed(2)),
        });
      }
    }

    // Serializar fechas ISO para Client Components e inyectar anteriorImpago
    const pagos: PagoItem[] = registros.map((r) => {
      const impago = mapaAnterioresImpagas.get(r.contratoId) || null;
      return serializePagoItem(r, impago);
    });

    return {
      success: true,
      pagos,
      totalRegistros,
      totalPaginas,
      paginaActual,
      estadisticas,
    };
  } catch (error) {
    console.error("Error al obtener pagos de cobranza:", error);
    return {
      success: false,
      error: "Error al cargar la información de cobranza",
      pagos: [],
      totalRegistros: 0,
      totalPaginas: 1,
      paginaActual: 1,
      estadisticas: {
        totalFacturado: 0,
        totalRecaudado: 0,
        totalPorCobrar: 0,
        totalEnMora: 0,
        cantidadTotal: 0,
        cantidadPagados: 0,
        cantidadPendientes: 0,
        cantidadVencidos: 0,
        cantidadParciales: 0,
        cantidadPorConfirmar: 0,
        cantidadPorConfirmarGlobal: 0,
        porcentajeRecaudado: 0,
      },
    };
  }
}

/**
 * Obtiene el detalle actualizado de una cuota mensual con su libro mayor completo
 */
export async function getDetallePago(id: string) {
  return getPagoDetalle(id);
}

/**
 * Registra un abono o pago en el Libro Mayor de Transacciones (1:N)
 */
export async function registrarPago(input: RegistrarPagoInput) {
  const authCheck = await requireAdminSession();
  if (!authCheck.ok) return { success: false, error: authCheck.error };

  try {
    const validado = registrarPagoSchema.safeParse(input);
    if (!validado.success) {
      return {
        success: false,
        error: validado.error.issues?.[0]?.message || "Datos del pago inválidos",
      };
    }

    const {
      pagoId,
      montoPagado,
      fechaPago,
      metodoPago,
      referencia,
      comprobanteUrl,
      notas,
      monedaOriginal,
      montoOriginal,
      montoBs,
      tasaBcv,
      tasaDolarBcvDia,
    } = validado.data;

    const fechaPagoDate = new Date(fechaPago);
    const esMonedaNacional = metodoPago === MetodoPago.PAGO_MOVIL || metodoPago === MetodoPago.TRANSFERENCIA;
    const monedaEfectiva = monedaOriginal || (esMonedaNacional ? MonedaTransaccion.VES : MonedaTransaccion.USD);
    const montoBsEfectivo = montoBs || (esMonedaNacional && tasaBcv ? Number((montoPagado * tasaBcv).toFixed(2)) : null);
    const montoOriginalEfectivo = montoOriginal || (esMonedaNacional && montoBsEfectivo ? montoBsEfectivo : montoPagado);

    // Resolver tasa Dólar BCV del día fuera de la transacción para calcular equivalencia en Finanzas
    let tasaDolarEfectiva = tasaDolarBcvDia ?? null;
    if (esMonedaNacional && !tasaDolarEfectiva) {
      try {
        const fechaDiaStr = fechaPago.split("T")[0];
        const tasaDia = await getTasaBcvPorFecha(fechaDiaStr);
        if (tasaDia?.tasa > 0) {
          tasaDolarEfectiva = tasaDia.tasa;
        }
      } catch {
        tasaDolarEfectiva = null;
      }
    }

    const pagoActualizado = await prisma.$transaction(async (tx) => {
      const pagoActual = await tx.pago.findUnique({
        where: { id: pagoId },
        include: { contrato: true },
      });

      if (!pagoActual) {
        throw new Error("El registro de cobro no existe");
      }

      // 0a. Regla de Imputación Secuencial (Fase 24): Bloquear pago si hay cuotas anteriores pendientes
      const cuotaAnteriorImpaga = await tx.pago.findFirst({
        where: {
          contratoId: pagoActual.contratoId,
          OR: [
            { periodoAno: { lt: pagoActual.periodoAno } },
            { periodoAno: pagoActual.periodoAno, periodoMes: { lt: pagoActual.periodoMes } },
          ],
          estado: { not: EstadoPago.PAGADO },
        },
        orderBy: [
          { periodoAno: "asc" },
          { periodoMes: "asc" },
        ],
        select: {
          periodoMes: true,
          periodoAno: true,
          montoEsperado: true,
          montoPagado: true,
        },
      });

      if (cuotaAnteriorImpaga) {
        const saldoImpago = Math.max(0, cuotaAnteriorImpaga.montoEsperado - cuotaAnteriorImpaga.montoPagado).toFixed(2);
        throw new Error(
          `Imputación contable bloqueada: el contrato tiene una cuota anterior pendiente (Período: ${cuotaAnteriorImpaga.periodoMes}/${cuotaAnteriorImpaga.periodoAno}, Resta: $${saldoImpago} USD). Por principio contable estricto, debes liquidar primero el período más antiguo.`
        );
      }

      // 0b. Regla de Tope de Calendario (Fase 24): Solo permitir liquidar hasta mesActual + 1 en hora Venezuela
      const [anoActualCalPago, mesActualCalPago] = obtenerFechaHoyVenezuela().split("-").map(Number);
      let maxMesAdelanto = mesActualCalPago + 1;
      let maxAnoAdelanto = anoActualCalPago;
      while (maxMesAdelanto > 12) {
        maxMesAdelanto -= 12;
        maxAnoAdelanto += 1;
      }

      const excedeTopeCalendario =
        pagoActual.periodoAno > maxAnoAdelanto ||
        (pagoActual.periodoAno === maxAnoAdelanto && pagoActual.periodoMes > maxMesAdelanto);

      if (excedeTopeCalendario) {
        throw new Error(
          `Solo se permite liquidar hasta 1 mes por encima del mes calendario actual (Tope permitido: ${maxMesAdelanto}/${maxAnoAdelanto}). Este período se habilitará automáticamente cuando el calendario avance.`
        );
      }

      const tasaRefContrato = pagoActual.contrato.tasaReferenciaBcv ?? TasaReferenciaBcv.USD;
      const tasaDolarTx =
        esMonedaNacional
          ? (tasaRefContrato === TasaReferenciaBcv.USD ? (tasaBcv || tasaDolarEfectiva) : tasaDolarEfectiva)
          : null;
      const montoUsdFinanzasTx =
        esMonedaNacional && tasaRefContrato === TasaReferenciaBcv.EUR && montoBsEfectivo && tasaDolarTx && tasaDolarTx > 0
          ? Number((montoBsEfectivo / tasaDolarTx).toFixed(2))
          : montoPagado;

      // 1. Asentar la transacción individual en el Libro Mayor
      await tx.transaccionPago.create({
        data: {
          pagoId,
          monto: montoPagado,
          monedaOriginal: monedaEfectiva,
          montoOriginal: montoOriginalEfectivo,
          montoBs: montoBsEfectivo,
          tasaBcv: tasaBcv || null,
          tasaReferenciaUsada: esMonedaNacional ? tasaRefContrato : null,
          tasaDolarBcvDia: tasaDolarTx,
          montoUsdFinanzas: montoUsdFinanzasTx,
          fechaPago: fechaPagoDate,
          metodoPago,
          referencia: referencia ? referencia.trim() : null,
          comprobanteUrl: comprobanteUrl && comprobanteUrl.trim() !== "" ? comprobanteUrl.trim() : null,
          notas: notas ? notas.trim() : null,
        },
      });

      // 2. Sumar todos los abonos registrados para esta cuota mensual
      const sumaAbonos = await tx.transaccionPago.aggregate({
        where: { pagoId },
        _sum: { monto: true, montoUsdFinanzas: true },
      });

      const totalAbonado = Number((sumaAbonos._sum.monto || 0).toFixed(2));
      const totalFinanzasUsd = Number((sumaAbonos._sum.montoUsdFinanzas ?? totalAbonado).toFixed(2));

      // 3. Evaluar estado del canon según el acumulado de abonos
      let nuevoEstado: EstadoPago = EstadoPago.PENDIENTE;
      if (totalAbonado >= pagoActual.montoEsperado) {
        nuevoEstado = EstadoPago.PAGADO;
      } else if (totalAbonado > 0) {
        nuevoEstado = EstadoPago.PARCIAL;
      } else {
        const ahora = new Date();
        nuevoEstado = ahora > pagoActual.fechaVencimiento ? EstadoPago.VENCIDO : EstadoPago.PENDIENTE;
      }

      // 4. Actualizar el encabezado del canon con los datos consolidados.
      // Solo conservamos comprobanteUrl en el encabezado cuando la cuota queda PAGADA;
      // en abonos PARCIALes el voucher ya quedó guardado en TransaccionPago y el encabezado
      // debe quedar libre para no seguir marcando la cuota como "Por Confirmar".
      const comprobanteLimpio =
        comprobanteUrl && comprobanteUrl.trim() !== "" ? comprobanteUrl.trim() : null;
      const pagoActualizadoTx = await tx.pago.update({
        where: { id: pagoId },
        data: {
          montoPagado: totalAbonado,
          monedaOriginal: monedaEfectiva,
          montoOriginal: montoOriginalEfectivo,
          montoBs: montoBsEfectivo,
          tasaBcv: tasaBcv || null,
          tasaReferenciaUsada: esMonedaNacional ? tasaRefContrato : null,
          tasaDolarBcvDia: tasaDolarTx,
          montoUsdFinanzas: totalFinanzasUsd,
          fechaPago: fechaPagoDate,
          metodoPago,
          referencia: referencia ? referencia.trim() : null,
          comprobanteUrl: nuevoEstado === EstadoPago.PAGADO ? comprobanteLimpio : null,
          notas: notas ? notas.trim() : null,
          estado: nuevoEstado,
        },
        select: PAGO_SELECT,
      });

      // 5. Si la cuota quedó liquidada (PAGADO), habilitar automáticamente el siguiente canon correlativo si no excede el tope de 1 mes arriba del mes actual
      if (nuevoEstado === EstadoPago.PAGADO) {
        const sigMes = pagoActual.periodoMes === 12 ? 1 : pagoActual.periodoMes + 1;
        const sigAno = pagoActual.periodoMes === 12 ? pagoActual.periodoAno + 1 : pagoActual.periodoAno;
        const noExcedeTope =
          sigAno < maxAnoAdelanto || (sigAno === maxAnoAdelanto && sigMes <= maxMesAdelanto);

        if (noExcedeTope) {
          const finMesSig = new Date(Date.UTC(sigAno, sigMes, 0, 23, 59, 59, 999));

          if (pagoActual.contrato.fechaFin >= finMesSig) {
            const yaExisteSig = await tx.pago.findFirst({
              where: {
                contratoId: pagoActual.contratoId,
                periodoMes: sigMes,
                periodoAno: sigAno,
              },
              select: { id: true },
            });

            if (!yaExisteSig) {
              const ultimoDiaSig = finMesSig.getUTCDate();
              const diaEfectivoSig = Math.min(pagoActual.contrato.diaCobro, ultimoDiaSig);
              const fechaVenceSig = new Date(Date.UTC(sigAno, sigMes - 1, diaEfectivoSig, 23, 59, 59, 999));

              await tx.pago.createMany({
                data: [
                  {
                    contratoId: pagoActual.contratoId,
                    periodoMes: sigMes,
                    periodoAno: sigAno,
                    montoEsperado: pagoActual.contrato.montoAlquiler,
                    montoPagado: 0,
                    fechaVencimiento: fechaVenceSig,
                    estado: EstadoPago.PENDIENTE,
                  },
                ],
                skipDuplicates: true,
              });
            }
          }
        }
      }

      return pagoActualizadoTx;
    });

    // Enviar notificación por correo al inquilino en segundo plano (respuesta instantánea < 150ms)
    const inquilino = pagoActualizado.contrato.inquilino;
    const emailDestino = inquilino.email || inquilino.usuario?.email;
    if (emailDestino && emailDestino.includes("@")) {
      const saldoRestante = Math.max(0, pagoActualizado.montoEsperado - pagoActualizado.montoPagado);
      const pagoSerializado = serializePagoItem(pagoActualizado);
      const estaLiquidado = pagoActualizado.estado === EstadoPago.PAGADO || saldoRestante <= 0;

      ejecutarEnSegundoPlano(async () => {
        let adjuntoPdf: { filename: string; content: Buffer } | null = null;
        if (estaLiquidado) {
          try {
            adjuntoPdf = await generarReciboPdfBuffer(pagoSerializado);
          } catch (pdfErr) {
            console.error("No se pudo generar el PDF de Nota de Entrega para adjuntar:", pdfErr);
          }
        }

        await enviarNotificacionPagoConfirmadoInquilino({
          inquilinoNombre: `${inquilino.nombre} ${inquilino.apellido || ""}`.trim(),
          inquilinoEmail: emailDestino,
          unidadCodigo: pagoActualizado.contrato.unidad.codigo,
          propiedadNombre: pagoActualizado.contrato.unidad.propiedad.nombre,
          periodoMes: pagoActualizado.periodoMes,
          periodoAno: pagoActualizado.periodoAno,
          montoAbonado: montoPagado,
          montoTotalEsperado: pagoActualizado.montoEsperado,
          montoTotalPagado: pagoActualizado.montoPagado,
          saldoRestante,
          estadoPago: pagoActualizado.estado,
          metodoPago,
          referencia: referencia ? referencia.trim() : null,
          fechaPago: fechaPagoDate,
          adjuntoPdf,
        });
      });
    }

    revalidatePath("/admin/cobranza");
    revalidatePath("/admin/inquilinos");
    revalidatePath("/admin/contratos");
    revalidatePath("/inquilino/pagos");
    revalidatePath("/inquilino/dashboard");

    return {
      success: true,
      pago: serializePagoItem(pagoActualizado),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Error al registrar el pago.";
    console.error("Error al registrar pago:", error);
    return { success: false, error: message };
  }
}

/**
 * Elimina un abono específico del Libro Mayor y recalcula el acumulado del canon
 */
export async function eliminarTransaccionPago(transaccionId: string) {
  const authCheck = await requireAdminSession();
  if (!authCheck.ok) return { success: false, error: authCheck.error };

  try {
    const transaccion = await prisma.transaccionPago.findUnique({
      where: { id: transaccionId },
      select: { id: true, pagoId: true, comprobanteUrl: true },
    });

    if (!transaccion) {
      return { success: false, error: "El abono no existe." };
    }

    if (transaccion.comprobanteUrl) {
      await eliminarArchivosUploadThing([transaccion.comprobanteUrl]).catch(() => null);
    }

    const pagoActualizado = await prisma.$transaction(async (tx) => {
      // 1. Eliminar la transacción del Libro Mayor
      await tx.transaccionPago.delete({
        where: { id: transaccionId },
      });

      // 2. Recalcular suma total de abonos restantes
      const suma = await tx.transaccionPago.aggregate({
        where: { pagoId: transaccion.pagoId },
        _sum: { monto: true, montoUsdFinanzas: true },
      });

      const nuevoMontoPagado = Number((suma._sum.monto || 0).toFixed(2));
      const nuevoMontoUsdFinanzas = Number((suma._sum.montoUsdFinanzas ?? nuevoMontoPagado).toFixed(2));
      const pagoActual = await tx.pago.findUnique({
        where: { id: transaccion.pagoId },
      });

      if (!pagoActual) throw new Error("Pago no encontrado");

      const ahora = new Date();
      let nuevoEstado: EstadoPago;
      if (nuevoMontoPagado >= pagoActual.montoEsperado) {
        nuevoEstado = EstadoPago.PAGADO;
      } else if (nuevoMontoPagado > 0) {
        nuevoEstado = EstadoPago.PARCIAL;
      } else {
        nuevoEstado = ahora > pagoActual.fechaVencimiento ? EstadoPago.VENCIDO : EstadoPago.PENDIENTE;
      }

      // 3. Obtener la última transacción restante para metadatos representativos
      const ultimaTransaccion = await tx.transaccionPago.findFirst({
        where: { pagoId: transaccion.pagoId },
        orderBy: { fechaPago: "desc" },
      });

      return await tx.pago.update({
        where: { id: transaccion.pagoId },
        data: {
          montoPagado: nuevoMontoPagado,
          montoUsdFinanzas: nuevoMontoPagado > 0 ? nuevoMontoUsdFinanzas : null,
          estado: nuevoEstado,
          fechaPago: ultimaTransaccion ? ultimaTransaccion.fechaPago : null,
          metodoPago: ultimaTransaccion ? ultimaTransaccion.metodoPago : null,
          referencia: ultimaTransaccion ? ultimaTransaccion.referencia : null,
          comprobanteUrl:
            nuevoEstado === EstadoPago.PAGADO && ultimaTransaccion
              ? ultimaTransaccion.comprobanteUrl
              : null,
          tasaBcv: ultimaTransaccion ? ultimaTransaccion.tasaBcv : null,
          tasaReferenciaUsada: ultimaTransaccion ? ultimaTransaccion.tasaReferenciaUsada : null,
          tasaDolarBcvDia: ultimaTransaccion ? ultimaTransaccion.tasaDolarBcvDia : null,
        },
        select: PAGO_SELECT,
      });
    });

    revalidatePath("/admin/cobranza");
    revalidatePath("/admin/inquilinos");
    revalidatePath("/admin/contratos");
    revalidatePath("/inquilino/pagos");
    revalidatePath("/inquilino/dashboard");

    return {
      success: true,
      pago: serializePagoItem(pagoActualizado),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Error al eliminar el abono.";
    console.error("Error al eliminar transacción:", error);
    return { success: false, error: message };
  }
}

/**
 * Revierte o anula todos los abonos de un canon registrado previamente
 */
export async function anularPago(pagoId: string) {
  const authCheck = await requireAdminSession();
  if (!authCheck.ok) return { success: false, error: authCheck.error };

  try {
    const pagoActual = await prisma.pago.findUnique({
      where: { id: pagoId },
      include: { transacciones: true },
    });

    if (!pagoActual) {
      return { success: false, error: "El registro de cobro no existe" };
    }

    // Si tiene comprobantes almacenados en transacciones o en la cuota, eliminarlos de UploadThing
    const urlsAEliminar: string[] = [];
    if (pagoActual.comprobanteUrl) urlsAEliminar.push(pagoActual.comprobanteUrl);
    pagoActual.transacciones.forEach((t) => {
      if (t.comprobanteUrl && !urlsAEliminar.includes(t.comprobanteUrl)) {
        urlsAEliminar.push(t.comprobanteUrl);
      }
    });

    if (urlsAEliminar.length > 0) {
      await eliminarArchivosUploadThing(urlsAEliminar).catch(() => null);
    }

    // Determinar si regresa a VENCIDO o PENDIENTE según la fecha actual
    const ahora = new Date();
    const nuevoEstado =
      ahora > pagoActual.fechaVencimiento ? EstadoPago.VENCIDO : EstadoPago.PENDIENTE;

    await prisma.$transaction(async (tx) => {
      // 1. Eliminar todas las transacciones asociadas en el Libro Mayor
      await tx.transaccionPago.deleteMany({
        where: { pagoId },
      });

      // 2. Restablecer el pago mensual a cero
      return await tx.pago.update({
        where: { id: pagoId },
        data: {
          montoPagado: 0,
          montoBs: null,
          montoOriginal: null,
          tasaBcv: null,
          tasaReferenciaUsada: null,
          tasaDolarBcvDia: null,
          montoUsdFinanzas: null,
          fechaPago: null,
          metodoPago: null,
          referencia: null,
          comprobanteUrl: null,
          notas: null,
          estado: nuevoEstado,
        },
        select: PAGO_SELECT,
      });
    });

    revalidatePath("/admin/cobranza");
    revalidatePath("/admin/inquilinos");
    revalidatePath("/admin/contratos");
    revalidatePath("/inquilino/pagos");
    revalidatePath("/inquilino/dashboard");

    return { success: true };
  } catch (error) {
    console.error("Error al anular pago:", error);
    return { success: false, error: "No se pudo anular el pago. Intente nuevamente." };
  }
}

/**
 * Obtiene lista reducida de propiedades para selector de filtros (aprovecha la caché Edge)
 */
export async function getPropiedadesCobranzaOpciones() {
  return await getPropiedadesOpciones();
}

/**
 * Carga los datos completos de un pago para el modal de ficha detallada (lazy loading)
 */
export async function getPagoDetalle(pagoId: string) {
  const authCheck = await requireAdminSession();
  if (!authCheck.ok) return { success: false, error: authCheck.error };

  try {
    const pago = await prisma.pago.findUnique({
      where: { id: pagoId },
      select: PAGO_SELECT,
    });

    if (!pago) {
      return { success: false, error: "Registro de cobro no encontrado" };
    }

    // Sanear encabezado si el comprobante ya fue asentado en el Libro Mayor y sigue en estado parcial
    if (
      pago.estado !== EstadoPago.PAGADO &&
      pago.comprobanteUrl &&
      pago.transacciones.some((t) => t.comprobanteUrl === pago.comprobanteUrl)
    ) {
      await prisma.pago.updateMany({
        where: {
          id: pago.id,
          comprobanteUrl: pago.comprobanteUrl,
          estado: { not: EstadoPago.PAGADO },
        },
        data: { comprobanteUrl: null },
      });
      pago.comprobanteUrl = null;
    }

    // Fase 24: Detectar si el contrato tiene cánones anteriores pendientes (Imputación correlativa)
    const cuotaAnteriorImpaga = await prisma.pago.findFirst({
      where: {
        contratoId: pago.contratoId,
        estado: { not: EstadoPago.PAGADO },
        OR: [
          { periodoAno: { lt: pago.periodoAno } },
          { periodoAno: pago.periodoAno, periodoMes: { lt: pago.periodoMes } },
        ],
      },
      select: {
        periodoMes: true,
        periodoAno: true,
        montoEsperado: true,
        montoPagado: true,
      },
      orderBy: [
        { periodoAno: "asc" },
        { periodoMes: "asc" },
      ],
    });

    const anteriorImpagoInfo = cuotaAnteriorImpaga
      ? {
          mes: cuotaAnteriorImpaga.periodoMes,
          ano: cuotaAnteriorImpaga.periodoAno,
          saldo: Number((cuotaAnteriorImpaga.montoEsperado - cuotaAnteriorImpaga.montoPagado).toFixed(2)),
        }
      : null;

    const serialized = serializePagoItem(pago, anteriorImpagoInfo);
    return { success: true, pago: serialized };
  } catch (error) {
    console.error("Error al obtener detalle del pago:", error);
    return { success: false, error: "No se pudo cargar la ficha del pago" };
  }
}

/**
 * Rechaza o descarta un comprobante bancario reportado por el inquilino notificándole el motivo
 */
export async function rechazarComprobanteReportadoAction(pagoId: string, motivo?: string) {
  const authCheck = await requireAdminSession();
  if (!authCheck.ok) return { success: false, error: authCheck.error };

  try {
    const pago = await prisma.pago.findUnique({
      where: { id: pagoId },
      include: {
        contrato: {
          include: {
            inquilino: {
              include: {
                usuario: { select: { email: true } },
              },
            },
            unidad: {
              include: {
                propiedad: true,
              },
            },
          },
        },
      },
    });

    if (!pago) {
      return { success: false, error: "El registro de cobro no existe." };
    }

    const notasActualizadas = [
      pago.notas,
      `[${new Date().toLocaleDateString("es-VE")}] Comprobante descartado por administración: ${motivo?.trim() || "No coincide con movimientos bancarios"}.`,
    ]
      .filter(Boolean)
      .join(" - ");

    // Limpiar el capture y la referencia para que el inquilino pueda corregirlo
    await prisma.pago.update({
      where: { id: pagoId },
      data: {
        comprobanteUrl: null,
        notas: notasActualizadas,
      },
    });

    // Enviar alerta al inquilino en segundo plano (respuesta instantánea < 150ms)
    const emailDestino = pago.contrato.inquilino.email || pago.contrato.inquilino.usuario?.email;
    if (emailDestino && emailDestino.includes("@")) {
      ejecutarEnSegundoPlano(async () => {
        await enviarNotificacionPagoRechazadoInquilino({
          inquilinoNombre: `${pago.contrato.inquilino.nombre} ${pago.contrato.inquilino.apellido || ""}`.trim(),
          inquilinoEmail: emailDestino,
          unidadCodigo: pago.contrato.unidad.codigo,
          propiedadNombre: pago.contrato.unidad.propiedad.nombre,
          periodoMes: pago.periodoMes,
          periodoAno: pago.periodoAno,
          referencia: pago.referencia,
          motivo: motivo?.trim() || null,
        });
      });
    }

    revalidatePath("/admin/cobranza");
    revalidatePath("/inquilino/pagos");
    revalidatePath("/inquilino/dashboard");

    return { success: true, message: "Comprobante descartado y notificado al inquilino." };
  } catch (error) {
    console.error("Error al rechazar comprobante:", error);
    return { success: false, error: "Ocurrió un error al descartar el comprobante." };
  }
}

/**
 * Obtiene la lista completa de cuotas morosas de periodos anteriores al mes actual (Fase 25)
 */
export async function getMorososHistoricosAction() {
  const authCheck = await requireAdminSession();
  if (!authCheck.ok) return { success: false, error: authCheck.error, pagos: [] };

  try {
    // Fecha local en Venezuela (evita desajustes por desfase UTC a fin de mes)
    const hoyStr = obtenerFechaHoyVenezuela();
    const [anoActualCal, mesActualCal] = hoyStr.split("-").map(Number);

    const registros = await prisma.pago.findMany({
      where: {
        estado: { not: EstadoPago.PAGADO },
        OR: [
          { periodoAno: { lt: anoActualCal } },
          { periodoAno: anoActualCal, periodoMes: { lt: mesActualCal } },
        ],
      },
      select: PAGO_LIST_SELECT,
      orderBy: [
        { periodoAno: "asc" },
        { periodoMes: "asc" },
        { estado: "asc" },
      ],
    });

    const pagos: PagoItem[] = registros.map((r) => serializePagoItem(r));

    return {
      success: true,
      pagos,
    };
  } catch (error) {
    console.error("Error al obtener morosos históricos:", error);
    return {
      success: false,
      error: "No se pudieron cargar los deudores históricos",
      pagos: [],
    };
  }
}

const actualizarSolvenciaSchema = z.object({
  pagoId: z.string().min(1, "El ID de la cuota es obligatorio"),
  luzSolvente: z.boolean(),
  luzNumeroFactura: z.string().optional().nullable(),
  luzComprobanteUrl: z.string().optional().nullable(),
  aguaSolvente: z.boolean(),
  aguaNumeroFactura: z.string().optional().nullable(),
  aguaComprobanteUrl: z.string().optional().nullable(),
  serviciosObservaciones: z.string().optional().nullable(),
});

export type ActualizarSolvenciaInput = z.infer<typeof actualizarSolvenciaSchema>;

/**
 * Registra o audita la solvencia mensual de servicios públicos (Corpoelec y Agua) de un local (Fase 27)
 */
export async function actualizarSolvenciaServiciosAction(input: ActualizarSolvenciaInput) {
  try {
    // Verificar sesión antes de cualquier operación de base de datos
    const session = await auth();
    if (!session?.user?.id) {
      return { success: false, error: "No autenticado. Por favor inicia sesión." };
    }

    const validacion = actualizarSolvenciaSchema.safeParse(input);
    if (!validacion.success) {
      return { success: false, error: validacion.error.issues?.[0]?.message || "Datos inválidos" };
    }

    const {
      pagoId,
      luzSolvente,
      luzNumeroFactura,
      luzComprobanteUrl,
      aguaSolvente,
      aguaNumeroFactura,
      aguaComprobanteUrl,
      serviciosObservaciones,
    } = validacion.data;

    // Si tiene foto o número de factura y no se indicó explícitamente false, se marca solvente
    const luzFinalSolvente = Boolean(luzSolvente || luzComprobanteUrl?.trim() || luzNumeroFactura?.trim());
    const aguaFinalSolvente = Boolean(aguaSolvente || aguaComprobanteUrl?.trim() || aguaNumeroFactura?.trim());

    const pago = await prisma.pago.findUnique({
      where: { id: pagoId },
      include: {
        contrato: {
          include: {
            unidad: {
              include: {
                propiedad: true,
              },
            },
            inquilino: true,
          },
        },
      },
    });

    if (!pago) {
      return { success: false, error: "Registro de cuota no encontrado" };
    }

    const esAdmin = session.user.rol === "ADMIN";
    const esInquilinoAsociado = pago.contrato.inquilino.usuarioId === session.user.id;
    if (!esAdmin && !esInquilinoAsociado) {
      return { success: false, error: "No autorizado para modificar la solvencia de este inmueble." };
    }

    const pagoActualizado = await prisma.pago.update({
      where: { id: pagoId },
      data: {
        luzSolvente: luzFinalSolvente,
        luzNumeroFactura: luzNumeroFactura?.trim() || null,
        luzComprobanteUrl: luzComprobanteUrl?.trim() || null,
        aguaSolvente: aguaFinalSolvente,
        aguaNumeroFactura: aguaNumeroFactura?.trim() || null,
        aguaComprobanteUrl: aguaComprobanteUrl?.trim() || null,
        serviciosObservaciones: serviciosObservaciones?.trim() || null,
        fechaRevisionServicios: new Date(),
      },
      select: PAGO_SELECT,
    });

    revalidatePath("/admin/cobranza");
    revalidatePath("/inquilino/pagos");

    // Si la administracion detecta un servicio insolvente, notificar al inquilino por correo
    if (esAdmin && (!luzFinalSolvente || !aguaFinalSolvente) && pago.contrato.inquilino.email) {
      const emailInquilino = pago.contrato.inquilino.email;
      const nombreInquilino = `${pago.contrato.inquilino.nombre} ${pago.contrato.inquilino.apellido || ""}`.trim();
      const codigoUnidad = pago.contrato.unidad.codigo;
      const nombrePropiedad = pago.contrato.unidad.propiedad.nombre;

      ejecutarEnSegundoPlano(async () => {
        await enviarNotificacionServiciosImpagos({
          inquilinoNombre: nombreInquilino,
          inquilinoEmail: emailInquilino,
          unidadCodigo: codigoUnidad,
          propiedadNombre: nombrePropiedad,
          periodoMes: pago.periodoMes,
          periodoAno: pago.periodoAno,
          luzSolvente: luzFinalSolvente,
          aguaSolvente: aguaFinalSolvente,
          serviciosObservaciones: serviciosObservaciones?.trim() || null,
        });
      });
    }

    return {
      success: true,
      data: serializePagoItem(pagoActualizado),
      message: `Solvencia de servicios actualizada para ${pago.contrato.unidad.codigo}.`,
    };
  } catch (error) {
    console.error("Error al actualizar solvencia de servicios:", error);
    return { success: false, error: "No se pudo actualizar el registro de solvencia de servicios." };
  }
}

/**
 * Envia un correo formal de aviso de vencimiento y estado de mora al inquilino
 */
export async function enviarAvisoMoraAction(pagoId: string) {
  try {
    const authCheck = await requireAdminSession();
    if (!authCheck.ok) return { success: false, error: authCheck.error };

    const pago = await prisma.pago.findUnique({
      where: { id: pagoId },
      include: {
        contrato: {
          include: {
            inquilino: true,
            unidad: {
              include: {
                propiedad: true,
              },
            },
          },
        },
      },
    });

    if (!pago) {
      return { success: false, error: "Registro de cobro no encontrado." };
    }

    if (!pago.contrato.inquilino.email || !pago.contrato.inquilino.email.includes("@")) {
      return { success: false, error: "El inquilino no tiene un correo electronico registrado." };
    }

    const saldoRestante = Math.max(0, Number((pago.montoEsperado - pago.montoPagado).toFixed(2)));
    if (saldoRestante <= 0 || pago.estado === EstadoPago.PAGADO) {
      return { success: false, error: "Esta cuota ya se encuentra solventada y liquidada." };
    }

    const tasaRefMora = pago.contrato.tasaReferenciaBcv ?? TasaReferenciaBcv.USD;
    let tasaMoraEfectiva = pago.tasaBcv ?? null;
    if (!tasaMoraEfectiva || tasaMoraEfectiva <= 0) {
      try {
        const tasasHoy = await getTasaBcvOficial();
        tasaMoraEfectiva = resolverTasaSegunReferencia(tasasHoy, tasaRefMora) || null;
      } catch {
        tasaMoraEfectiva = null;
      }
    }

    const resEmail = await enviarNotificacionAvisoMora({
      inquilinoNombre: `${pago.contrato.inquilino.nombre} ${pago.contrato.inquilino.apellido || ""}`.trim(),
      inquilinoEmail: pago.contrato.inquilino.email,
      unidadCodigo: pago.contrato.unidad.codigo,
      propiedadNombre: pago.contrato.unidad.propiedad.nombre,
      periodoMes: pago.periodoMes,
      periodoAno: pago.periodoAno,
      montoTotalEsperado: pago.montoEsperado,
      montoPagado: pago.montoPagado,
      saldoRestante,
      tasaBcv: tasaMoraEfectiva,
      tasaReferenciaBcv: tasaRefMora,
      fechaVencimiento: pago.fechaVencimiento,
    });

    if (!resEmail.success) {
      return { success: false, error: resEmail.error || "No se pudo despachar el correo de mora." };
    }

    return {
      success: true,
      message: `Aviso de mora enviado exitosamente a ${pago.contrato.inquilino.email}.`,
    };
  } catch (error) {
    console.error("Error al enviar aviso de mora:", error);
    return { success: false, error: "Error al despachar el aviso de mora." };
  }
}

/**
 * Envía directamente al correo del inquilino la Nota de Entrega oficial en PDF adjunto
 */
export async function enviarReciboPorCorreoAction(pagoId: string) {
  try {
    const authCheck = await requireAdminSession();
    if (!authCheck.ok) return { success: false, error: authCheck.error };

    const pago = await prisma.pago.findUnique({
      where: { id: pagoId },
      select: PAGO_SELECT,
    });

    if (!pago) {
      return { success: false, error: "Registro de cobro no encontrado." };
    }

    if (pago.montoPagado <= 0) {
      return { success: false, error: "Este período aún no tiene pagos ni abonos acreditados." };
    }

    const inquilino = pago.contrato.inquilino;
    const emailDestino = inquilino.email || inquilino.usuario?.email;
    if (!emailDestino || !emailDestino.includes("@")) {
      return { success: false, error: "El inquilino no tiene un correo electrónico válido registrado." };
    }

    const pagoSerializado = serializePagoItem(pago);
    const adjuntoPdf = await generarReciboPdfBuffer(pagoSerializado);
    const saldoRestante = Math.max(0, Number((pago.montoEsperado - pago.montoPagado).toFixed(2)));

    const resEmail = await enviarNotificacionPagoConfirmadoInquilino({
      inquilinoNombre: `${inquilino.nombre} ${inquilino.apellido || ""}`.trim(),
      inquilinoEmail: emailDestino,
      unidadCodigo: pago.contrato.unidad.codigo,
      propiedadNombre: pago.contrato.unidad.propiedad.nombre,
      periodoMes: pago.periodoMes,
      periodoAno: pago.periodoAno,
      montoAbonado: pago.montoPagado,
      montoTotalEsperado: pago.montoEsperado,
      montoTotalPagado: pago.montoPagado,
      saldoRestante,
      estadoPago: pago.estado,
      metodoPago: pago.metodoPago ?? MetodoPago.EFECTIVO_USD,
      referencia: pago.referencia,
      fechaPago: pago.fechaPago ?? pago.updatedAt,
      adjuntoPdf,
    });

    if (!resEmail.success) {
      return { success: false, error: resEmail.error || "No se pudo enviar el recibo por correo." };
    }

    return {
      success: true,
      message: `Nota de Entrega PDF enviada exitosamente a ${emailDestino}.`,
    };
  } catch (error) {
    console.error("Error al enviar Nota de Entrega por correo:", error);
    return { success: false, error: "Error al despachar la Nota de Entrega por correo." };
  }
}
