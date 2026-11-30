import { sendEmail } from "@/lib/email";
import { NOMBRES_METODOS } from "@/lib/constants/pagos";
import { MetodoPago, MonedaTransaccion } from "@prisma/client";

export interface NotificacionComprobanteEgresoParams {
  beneficiarioNombre: string;
  beneficiarioEmail: string;
  concepto: string;
  montoUsd: number;
  monedaOriginal: MonedaTransaccion;
  montoOriginal?: number | null;
  tasaBcv?: number | null;
  metodoPago: MetodoPago;
  referencia?: string | null;
  fecha: Date | string;
  propiedadNombre?: string | null;
}

// Envía comprobante digital de pago / egreso a empleados o proveedores
export async function enviarNotificacionComprobanteEgreso(
  params: NotificacionComprobanteEgresoParams
): Promise<{ success: boolean; messageId?: string; error?: string }> {
  try {
    const {
      beneficiarioNombre,
      beneficiarioEmail,
      concepto,
      montoUsd,
      monedaOriginal,
      montoOriginal,
      tasaBcv,
      metodoPago,
      referencia,
      fecha,
      propiedadNombre,
    } = params;

    if (!beneficiarioEmail || !beneficiarioEmail.includes("@")) {
      return {
        success: false,
        error: "El correo electrónico de destino no es válido.",
      };
    }

    const metodoLabel = NOMBRES_METODOS[metodoPago] || metodoPago;
    const esBolivares = monedaOriginal === MonedaTransaccion.VES && (montoOriginal ?? 0) > 0;

    const fechaFormateada = (() => {
      try {
        const d = new Date(fecha);
        if (!isNaN(d.getTime())) {
          return d.toLocaleDateString("es-VE", {
            day: "2-digit",
            month: "short",
            year: "numeric",
            timeZone: "America/Caracas",
          });
        }
      } catch {
        // Fallback a cadena original
      }
      return String(fecha);
    })();

    const html = `
<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Comprobante de Pago - Inmobiliaria Conté</title>
  <style>
    @media only screen and (max-width: 540px) {
      .email-wrapper { padding: 12px 6px !important; }
      .email-container { width: 100% !important; border-radius: 12px !important; }
      .email-header { padding: 18px 16px !important; }
      .email-body { padding: 20px 16px !important; }
      .email-card { padding: 16px 14px !important; }
      .field-label { display: block !important; width: 100% !important; margin-bottom: 2px !important; }
      .field-value { display: block !important; width: 100% !important; margin-bottom: 8px !important; }
    }
  </style>
</head>
<body style="margin: 0; padding: 0; background-color: #F1F5F9; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; -webkit-font-smoothing: antialiased;">
  <table width="100%" border="0" cellspacing="0" cellpadding="0" class="email-wrapper" style="background-color: #F1F5F9; padding: 24px 10px;">
    <tr>
      <td align="center">
        <table width="100%" border="0" cellspacing="0" cellpadding="0" class="email-container" style="max-width: 540px; background-color: #FFFFFF; border-radius: 14px; overflow: hidden; border: 1px solid #E2E8F0; box-shadow: 0 4px 16px rgba(28, 37, 57, 0.06);">
          <tr>
            <td class="email-header" style="background-color: #1C2539; padding: 20px 24px; border-bottom: 3px solid #175E38;">
              <table width="100%" border="0" cellspacing="0" cellpadding="0">
                <tr>
                  <td>
                    <h1 style="margin: 0; color: #FFFFFF; font-size: 15px; font-weight: 800; letter-spacing: 0.5px; text-transform: uppercase;">
                      INMOBILIARIA CONTÉ
                    </h1>
                    <p style="margin: 2px 0 0 0; color: #94A3B8; font-size: 11px; font-weight: 500;">
                      Comprobante Digital de Pago Emitido
                    </p>
                  </td>
                  <td align="right">
                    <span style="display: inline-block; background-color: #175E38; color: #FFFFFF; font-size: 10px; font-weight: 800; padding: 4px 10px; border-radius: 12px; text-transform: uppercase; letter-spacing: 0.5px;">
                      PAGO REALIZADO
                    </span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <tr>
            <td class="email-body" style="padding: 24px 24px 20px 24px;">
              <p style="margin: 0 0 10px 0; color: #0F172A; font-size: 15px; font-weight: 700;">
                Estimado(a) ${beneficiarioNombre}:
              </p>
              <p style="margin: 0 0 18px 0; color: #475569; font-size: 13.5px; line-height: 1.5;">
                Te compartimos la constancia digital del pago emitido por <strong>Inmobiliaria Conté C.A.</strong> correspondiente al concepto detallado a continuación.
              </p>

              <div class="email-card" style="background-color: #F8FAFC; border: 1px solid #E2E8F0; border-radius: 12px; padding: 18px; margin-bottom: 16px;">
                <table width="100%" border="0" cellspacing="0" cellpadding="0" style="margin-bottom: 12px; border-bottom: 1px solid #E2E8F0; padding-bottom: 12px;">
                  <tr>
                    <td>
                      <span style="font-size: 11px; font-weight: 700; color: #64748B; text-transform: uppercase; letter-spacing: 0.5px;">
                        ${esBolivares ? "Monto Pagado (Bs.)" : "Monto Pagado (USD)"}
                      </span>
                      <div style="font-size: 22px; font-weight: 900; color: #175E38; margin-top: 2px;">
                        ${
                          esBolivares
                            ? `Bs. ${(montoOriginal ?? 0).toLocaleString("es-VE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                            : `$${montoUsd.toFixed(2)} USD`
                        }
                      </div>
                      ${
                        esBolivares
                          ? `<div style="font-size: 11px; font-weight: 600; color: #64748B; margin-top: 2px;">Equivalente: $${montoUsd.toFixed(2)} USD${tasaBcv ? ` (Tasa BCV: ${tasaBcv.toFixed(2)} Bs/$)` : ""}</div>`
                          : ""
                      }
                    </td>
                    <td align="right" valign="top">
                      <span style="font-size: 11px; font-weight: 700; color: #64748B; text-transform: uppercase; letter-spacing: 0.5px;">
                        Fecha
                      </span>
                      <div style="font-size: 13px; font-weight: 800; color: #0F172A; margin-top: 2px;">
                        ${fechaFormateada}
                      </div>
                    </td>
                  </tr>
                </table>

                <table width="100%" border="0" cellspacing="0" cellpadding="0" style="font-size: 13px; line-height: 1.5;">
                  <tr>
                    <td class="field-label" style="padding: 5px 0; color: #64748B; font-weight: 600; width: 38%;">Concepto:</td>
                    <td class="field-value" style="padding: 5px 0; color: #0F172A; font-weight: 700;">
                      ${concepto}
                    </td>
                  </tr>
                  <tr>
                    <td class="field-label" style="padding: 5px 0; color: #64748B; font-weight: 600;">Vía de Pago:</td>
                    <td class="field-value" style="padding: 5px 0; color: #0F172A; font-weight: 700;">
                      ${metodoLabel}
                    </td>
                  </tr>
                  ${
                    referencia
                      ? `
                  <tr>
                    <td class="field-label" style="padding: 5px 0; color: #64748B; font-weight: 600;">N° Referencia:</td>
                    <td class="field-value" style="padding: 5px 0; color: #0F172A; font-weight: 700; font-family: monospace;">
                      ${referencia}
                    </td>
                  </tr>
                  `
                      : ""
                  }
                  ${
                    propiedadNombre
                      ? `
                  <tr>
                    <td class="field-label" style="padding: 5px 0; color: #64748B; font-weight: 600;">Inmueble:</td>
                    <td class="field-value" style="padding: 5px 0; color: #0F172A; font-weight: 700;">
                      ${propiedadNombre}
                    </td>
                  </tr>
                  `
                      : ""
                  }
                </table>
              </div>
            </td>
          </tr>

          <tr>
            <td style="background-color: #F8FAFC; padding: 14px 20px; text-align: center; border-top: 1px solid #E2E8F0;">
              <p style="margin: 0; color: #94A3B8; font-size: 11px; line-height: 1.4;">
                Inmobiliaria Conté C.A. • Comprobante administrativo de pago emitido electrónicamente.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
    `;

    const info = await sendEmail({
      to: beneficiarioEmail.trim(),
      subject: `Comprobante de Pago: ${concepto} — Inmobiliaria Conté`,
      html,
    });

    return { success: true, messageId: info?.messageId };
  } catch (error: unknown) {
    console.error("Error al enviar comprobante de egreso por correo:", error);
    const errMsg = error instanceof Error ? error.message : "Error desconocido";
    return { success: false, error: errMsg };
  }
}
