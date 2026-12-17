/**
 * Festivos de Colombia (Ley 51 de 1983, "Ley Emiliani") calculados por año.
 * Las fechas se manejan como cadenas 'YYYY-MM-DD' en hora de Colombia.
 */

function ymd(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function utcDate(y: number, m: number, d: number): Date {
  return new Date(Date.UTC(y, m - 1, d));
}

function addDays(d: Date, n: number): Date {
  return new Date(d.getTime() + n * 86_400_000);
}

/** Lleva la fecha al lunes siguiente si no cae en lunes. */
function nextMonday(d: Date): Date {
  const dow = d.getUTCDay(); // 0 domingo ... 1 lunes
  const delta = (8 - dow) % 7;
  return addDays(d, delta);
}

/** Domingo de Pascua (algoritmo anónimo gregoriano). */
export function easterSunday(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return utcDate(year, month, day);
}

const cache = new Map<number, Set<string>>();

export function colombianHolidays(year: number): Set<string> {
  const cached = cache.get(year);
  if (cached) return cached;

  const fixed = [
    utcDate(year, 1, 1),
    utcDate(year, 5, 1),
    utcDate(year, 7, 20),
    utcDate(year, 8, 7),
    utcDate(year, 12, 8),
    utcDate(year, 12, 25),
  ];
  const movedToMonday = [
    utcDate(year, 1, 6),
    utcDate(year, 3, 19),
    utcDate(year, 6, 29),
    utcDate(year, 8, 15),
    utcDate(year, 10, 12),
    utcDate(year, 11, 1),
    utcDate(year, 11, 11),
  ].map(nextMonday);
  const easter = easterSunday(year);
  const easterBased = [
    addDays(easter, -3), // Jueves Santo
    addDays(easter, -2), // Viernes Santo
    addDays(easter, 43), // Ascensión (lunes)
    addDays(easter, 64), // Corpus Christi (lunes)
    addDays(easter, 71), // Sagrado Corazón (lunes)
  ];

  const set = new Set([...fixed, ...movedToMonday, ...easterBased].map(ymd));
  cache.set(year, set);
  return set;
}

export function isColombianHoliday(dateYmd: string): boolean {
  const year = Number(dateYmd.slice(0, 4));
  return colombianHolidays(year).has(dateYmd);
}
