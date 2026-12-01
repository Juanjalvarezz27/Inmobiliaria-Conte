import { EstadoPago } from "@prisma/client";
import { MESES } from "@/lib/date-utils";
import { getWhatsAppUrl } from "@/lib/formatters";
import type { PagoItem } from "./types";

// Construye el mensaje contextual de WhatsApp considerando abonos previos y saldo pendiente
export function buildPagoWhatsAppMessage(pago: PagoItem, nombreMes?: string): string {
  const inquilino = pago.contrato.inquilino;
  const unidad = pago.contrato.unidad;
  const propiedadNombre = unidad.propiedad?.nombre;
  const mesLabel = nombreMes || MESES[(pago.periodoMes || 1) - 1] || `Mes ${pago.periodoMes}`;
  const saldoPendiente = Math.max(0, pago.montoEsperado - pago.montoPagado);
  const tieneAbono = pago.montoPagado > 0;
  const ubicacion = propiedadNombre ? `${unidad.codigo} en ${propiedadNombre}` : unidad.codigo;
  const fechaVence = new Date(pago.fechaVencimiento).toLocaleDateString("es-VE", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });

  if (pago.estado === EstadoPago.PAGADO) {
    return `Hola ${inquilino.nombre}, le saludamos de Inmobiliaria Conté. Le confirmamos que hemos recibido satisfactoriamente su pago de $${pago.montoPagado.toFixed(2)} USD por concepto del canon de ${mesLabel} ${pago.periodoAno} del espacio ${ubicacion}. ¡Muchas gracias por su puntualidad!`;
  }

  if (pago.estado === EstadoPago.VENCIDO) {
    const detalleMonto = tieneAbono
      ? `mantiene un saldo pendiente vencido de $${saldoPendiente.toFixed(2)} USD (abonado $${pago.montoPagado.toFixed(2)} USD de $${pago.montoEsperado.toFixed(2)} USD)`
      : `($${saldoPendiente.toFixed(2)} USD) se encuentra vencido desde el ${fechaVence}`;
    return `Hola ${inquilino.nombre}, le saludamos de Inmobiliaria Conté. Le escribimos cordialmente para recordarle que el canon de ${mesLabel} ${pago.periodoAno} del espacio ${ubicacion} ${detalleMonto}. Agradecemos gestionar la cancelación a la brevedad y compartir el comprobante.`;
  }

  if (pago.estado === EstadoPago.PARCIAL || tieneAbono) {
    return `Hola ${inquilino.nombre}, le saludamos de Inmobiliaria Conté. Le recordamos que para el canon de ${mesLabel} ${pago.periodoAno} del espacio ${ubicacion} mantiene un saldo pendiente de $${saldoPendiente.toFixed(2)} USD (abonado $${pago.montoPagado.toFixed(2)} USD de $${pago.montoEsperado.toFixed(2)} USD). Agradecemos coordinar la cancelación del restante.`;
  }

  return `Hola ${inquilino.nombre}, le saludamos de Inmobiliaria Conté. Le recordamos que el canon de ${mesLabel} ${pago.periodoAno} ($${saldoPendiente.toFixed(2)} USD) del espacio ${ubicacion} tiene como fecha de cobro el ${fechaVence}. Quedamos atentos para recibir el comprobante.`;
}

// Retorna la URL de WhatsApp lista para el cobro indicado
export function getPagoWhatsAppUrl(pago: PagoItem, nombreMes?: string): string {
  return getWhatsAppUrl(pago.contrato.inquilino.telefono, buildPagoWhatsAppMessage(pago, nombreMes));
}
