import fs from "fs/promises";
import path from "path";
import type { PagoItem } from "@/app/admin/cobranza/types";
import {
  construirNombreArchivoRecibo,
  construirReciboPdfBytes,
} from "@/app/admin/cobranza/generarReciboPdf";

// Caché en memoria de servidor para evitar lecturas repetidas de fuentes y logo en disco
const serverAssetsCache = new Map<string, Uint8Array>();

async function cargarAssetDesdePublic(rutaPublica: string): Promise<Uint8Array | null> {
  if (serverAssetsCache.has(rutaPublica)) {
    return serverAssetsCache.get(rutaPublica)!;
  }

  try {
    const rutaRelativa = rutaPublica.replace(/^\/+/, "");
    const rutaAbsoluta = path.join(process.cwd(), "public", rutaRelativa);
    const buffer = await fs.readFile(rutaAbsoluta);
    const bytes = new Uint8Array(buffer);
    serverAssetsCache.set(rutaPublica, bytes);
    return bytes;
  } catch (error) {
    console.warn(`No se pudo cargar recurso PDF ${rutaPublica} desde public/:`, error);
    return null;
  }
}

// Genera el Buffer del PDF oficial de Nota de Entrega listo para adjuntar en nodemailer
export async function generarReciboPdfBuffer(
  pago: PagoItem
): Promise<{ filename: string; content: Buffer }> {
  const pdfBytes = await construirReciboPdfBytes(pago, cargarAssetDesdePublic);
  const filename = `${construirNombreArchivoRecibo(pago)}.pdf`;

  return {
    filename,
    content: Buffer.from(pdfBytes),
  };
}
