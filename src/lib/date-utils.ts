// Utilidades de formateo de fecha y hora deterministas
// Eliminan diferencias de espacio en blanco (ICU non-breaking spaces) que disparan errores de hidratación

export const MESES = [
  "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
  "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"
];

// Arreglo indexado de 1 a 12 (índice 0 es vacío para acceso 1-based directo)
export const NOMBRES_MESES = [
  "",
  "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
  "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"
];

// Opciones estandarizadas para componentes <Select />
export const OPCIONES_MESES = MESES.map((label, index) => ({
  value: String(index + 1),
  label,
}));

export const MESES_ABREV = [
  "ene", "feb", "mar", "abr", "may", "jun",
  "jul", "ago", "sep", "oct", "nov", "dic"
];

export const DIAS_SEMANA = [
  "Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"
];

export const DIAS_ABREV = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];

// Obtiene el nombre del mes a partir de su número (1 = Enero, 12 = Diciembre)
export function getNombreMes(mes: number): string {
  if (mes >= 1 && mes <= 12) {
    return MESES[mes - 1];
  }
  return "";
}

// Normalización de zona horaria oficial venezolana (America/Caracas, UTC-4)
export const ZONA_HORARIA_VENEZUELA = "America/Caracas";
export const OFFSET_CARACAS_HORAS = 4; // UTC-4 permanente en Venezuela

// Obtiene el día de la semana (0=Dom..6=Sáb) para una terna año/mes/día en Caracas
function getDiaSemanaVenezuela(ano: number, mes: number, dia: number): number {
  return new Date(Date.UTC(ano, mes - 1, dia, 12, 0, 0)).getUTCDay();
}

// Construye un Date UTC equivalente a la hora local de Caracas (UTC-4)
export function crearFechaCaracas(
  ano: number,
  mes: number,
  dia: number,
  hora = 0,
  minuto = 0,
  segundo = 0
): Date {
  return new Date(Date.UTC(ano, mes - 1, dia, hora + OFFSET_CARACAS_HORAS, minuto, segundo, 0));
}

// Formatea un Date o ISO string a YYYY-MM-DD en hora de Caracas
export function formatearFechaISOVenezuela(fecha?: Date | string | null): string {
  const { ano, mes, dia } = getPartesFechaVenezuela(fecha);
  return `${ano}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
}

// Formatea hora en formato 24 horas en hora de Caracas: "14:30"
export function formatearHora24(isoStr: string | null | undefined): string {
  if (!isoStr) return "--:--";
  try {
    const d = new Date(isoStr);
    if (isNaN(d.getTime())) return "--:--";
    const { hora, minuto } = getPartesFechaVenezuela(d);
    return `${String(hora).padStart(2, "0")}:${String(minuto).padStart(2, "0")}`;
  } catch {
    return "--:--";
  }
}

// Formatea hora en formato 12 horas en hora de Caracas con espacio ASCII estándar
export function formatearHora12(isoStr: string | null | undefined): string {
  if (!isoStr) return "--:--";
  try {
    const d = new Date(isoStr);
    if (isNaN(d.getTime())) return "--:--";
    const { hora, minuto } = getPartesFechaVenezuela(d);
    const ampm = hora >= 12 ? "p. m." : "a. m.";
    const hours12 = hora % 12 || 12;
    return `${String(hours12).padStart(2, "0")}:${String(minuto).padStart(2, "0")} ${ampm}`;
  } catch {
    return "--:--";
  }
}

// Formatea fecha larga determinista en hora de Caracas: "Miércoles, 21 de Octubre de 2026"
export function formatearFechaLarga(date: Date = new Date()): string {
  try {
    const { ano, mes, dia } = getPartesFechaVenezuela(date);
    const diaSemana = DIAS_SEMANA[getDiaSemanaVenezuela(ano, mes, dia)];
    const mesNombre = MESES[mes - 1];
    return `${diaSemana}, ${dia} de ${mesNombre} de ${ano}`;
  } catch {
    return "";
  }
}

// Formatea fecha corta determinista en hora de Caracas: "mié, 21 oct"
export function formatearFechaCorta(isoStr: string | null | undefined): string {
  if (!isoStr) return "--";
  try {
    const d = new Date(isoStr);
    if (isNaN(d.getTime())) return "--";
    const { ano, mes, dia } = getPartesFechaVenezuela(d);
    const diaSem = DIAS_ABREV[getDiaSemanaVenezuela(ano, mes, dia)];
    const mesAbrev = MESES_ABREV[mes - 1];
    return `${diaSem}, ${dia} ${mesAbrev}`;
  } catch {
    return "--";
  }
}

// Formatea fecha numérica en hora de Caracas: "21/10/2026"
export function formatearFechaNumerica(isoStr: string | null | undefined): string {
  if (!isoStr) return "--/--/----";
  try {
    const d = new Date(isoStr);
    if (isNaN(d.getTime())) return "--/--/----";
    const { ano, mes, dia } = getPartesFechaVenezuela(d);
    return `${String(dia).padStart(2, "0")}/${String(mes).padStart(2, "0")}/${ano}`;
  } catch {
    return "--/--/----";
  }
}

// Formatea fecha en español determinista en hora de Caracas: "21 de Octubre de 2026"
export function formatearFechaEspanol(isoStr: string | null | undefined): string {
  if (!isoStr) return "--";
  try {
    const d = new Date(isoStr);
    if (isNaN(d.getTime())) return "--";
    const { ano, mes, dia } = getPartesFechaVenezuela(d);
    return `${dia} de ${MESES[mes - 1]} de ${ano}`;
  } catch {
    return "--";
  }
}

// Formatea cabecera para agrupación de eventos por día en hora de Caracas
export function formatearCabeceraFecha(isoStr: string | null | undefined): {
  titulo: string;
  esHoy: boolean;
  esAyer: boolean;
  fechaLimpia: string;
} {
  if (!isoStr) {
    return { titulo: "Fecha desconocida", esHoy: false, esAyer: false, fechaLimpia: "Fecha desconocida" };
  }
  try {
    const d = new Date(isoStr);
    if (isNaN(d.getTime())) {
      return { titulo: "Fecha inválida", esHoy: false, esAyer: false, fechaLimpia: "Fecha inválida" };
    }

    const pItem = getPartesFechaVenezuela(d);
    const pHoy = getPartesFechaVenezuela();
    const itemDay = Date.UTC(pItem.ano, pItem.mes - 1, pItem.dia);
    const hoyDay = Date.UTC(pHoy.ano, pHoy.mes - 1, pHoy.dia);
    const ayerDay = Date.UTC(pHoy.ano, pHoy.mes - 1, pHoy.dia - 1);

    const esHoy = itemDay === hoyDay;
    const esAyer = itemDay === ayerDay;

    const diaSem = DIAS_SEMANA[getDiaSemanaVenezuela(pItem.ano, pItem.mes, pItem.dia)];
    const mesNombre = MESES[pItem.mes - 1];
    const fechaLimpia = `${diaSem}, ${pItem.dia} de ${mesNombre}`;

    return {
      titulo: esHoy ? "Hoy" : esAyer ? "Ayer" : fechaLimpia,
      esHoy,
      esAyer,
      fechaLimpia,
    };
  } catch {
    return { titulo: "Fecha desconocida", esHoy: false, esAyer: false, fechaLimpia: "Fecha desconocida" };
  }
}

// Obtiene la fecha actual en Venezuela en formato YYYY-MM-DD
export function obtenerFechaHoyVenezuela(): string {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: ZONA_HORARIA_VENEZUELA,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return formatter.format(new Date());
}

// Desglosa una fecha en sus componentes locales de Venezuela
export function getPartesFechaVenezuela(fecha?: Date | string | null): {
  ano: number;
  mes: number;
  dia: number;
  hora: number;
  minuto: number;
  segundo: number;
} {
  const d = fecha ? (typeof fecha === "string" ? new Date(fecha) : fecha) : new Date();
  if (isNaN(d.getTime())) {
    const ahora = new Date();
    return getPartesFechaVenezuela(ahora);
  }
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: ZONA_HORARIA_VENEZUELA,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const map: Record<string, number> = {};
  for (const part of formatter.formatToParts(d)) {
    if (part.type !== "literal") {
      map[part.type] = Number(part.value);
    }
  }
  return {
    ano: map.year,
    mes: map.month,
    dia: map.day,
    hora: map.hour === 24 ? 0 : map.hour,
    minuto: map.minute,
    segundo: map.second,
  };
}

// Obtiene el rango exacto de inicio y fin de una jornada en hora venezolana
export function getRangosDiaVenezuela(fecha?: Date | string | null): {
  inicioDia: Date;
  finDia: Date;
  ano: number;
  mes: number;
  dia: number;
} {
  const { ano, mes, dia } = getPartesFechaVenezuela(fecha);
  const inicioDia = new Date(Date.UTC(ano, mes - 1, dia, 4, 0, 0, 0));
  const finDia = new Date(Date.UTC(ano, mes - 1, dia + 1, 3, 59, 59, 999));
  return { inicioDia, finDia, ano, mes, dia };
}

// Obtiene el rango exacto de inicio y fin de un mes en hora venezolana
export function getRangosMesVenezuela(ano?: number, mes?: number): {
  inicioMes: Date;
  finMes: Date;
  diasEnMes: number;
} {
  const ahora = getPartesFechaVenezuela();
  const anio = ano ?? ahora.ano;
  const mesNum = mes ?? ahora.mes;
  const diasEnMes = new Date(Date.UTC(anio, mesNum, 0)).getUTCDate();
  const inicioMes = new Date(Date.UTC(anio, mesNum - 1, 1, 4, 0, 0, 0));
  const finMes = new Date(Date.UTC(anio, mesNum, 1, 3, 59, 59, 999));
  return { inicioMes, finMes, diasEnMes };
}


