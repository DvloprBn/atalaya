// v1.1 · La configuración del modo invitado (DECISIONES.md, 2026-12-18). Aparte de env.ts, como la de la demo.
// Sin GUEST_MODE=true no hay invitados: la ruta de entrada responde 404 y el registro sigue abierto.

export interface GuestConfig {
  /** Cuánto vive un invitado. 2 h; desarrollo y CI lo bajan para probar el barrido sin esperar. */
  accountTtlS: number;
  /** Invitados vivos a la vez, en total. Protege la base, el disco (4 archivos por invitado) y el worker. */
  maxLive: number;
  /** Invitados nuevos por hora, en total (el tope por IP lo pone el limitador de la ruta). */
  newPerHour: number;
  /** Análisis que un invitado puede EMPEZAR en toda su vida (borrar uno no devuelve el cupo). */
  analysesPerGuest: number;
  /** Análisis al día entre TODOS los invitados: lo que el worker está dispuesto a gastar en visitas anónimas. */
  analysesPerDay: number;
  /** Carpeta con los datos de ejemplo que recibe cada invitado (los llena scripts/preparar-ejemplos.sh). */
  samplesDir: string;
}

/** Las cifras aprobadas por el dueño el 2026-12-18. */
export const GUEST_ACCOUNT_TTL_S = 2 * 60 * 60;
export const GUEST_LIMITS = { maxLive: 30, newPerHour: 60, analysesPerGuest: 6, analysesPerDay: 200 } as const;

/** null = sin modo invitado. Se niega a arrancar con un valor raro, igual que la demo. */
export function loadGuest(source: NodeJS.ProcessEnv): GuestConfig | null {
  const mode = source.GUEST_MODE ?? 'false';
  if (mode !== 'true' && mode !== 'false') throw new Error('GUEST_MODE debe ser true o false');
  if (mode === 'false') return null;
  // En público hay UN modo: con los dos encendidos el registro estaría abierto y cerrado a la vez.
  if (source.DEMO_MODE === 'true') throw new Error('GUEST_MODE y DEMO_MODE no se encienden juntos: elige uno');

  const accountTtlS = Number(source.GUEST_ACCOUNT_TTL_S ?? GUEST_ACCOUNT_TTL_S);
  if (!Number.isInteger(accountTtlS) || accountTtlS < 10 || accountTtlS > GUEST_ACCOUNT_TTL_S) {
    throw new Error('GUEST_ACCOUNT_TTL_S debe ser un entero de 10 a 7200 (2 h)');
  }
  // La pantalla le promete al invitado «se borra en 2 horas»: en producción la cifra no se mueve.
  if (source.NODE_ENV === 'production' && accountTtlS !== GUEST_ACCOUNT_TTL_S) {
    throw new Error('En producción GUEST_ACCOUNT_TTL_S debe ser 7200 (2 h)');
  }
  // El tope de vivos se puede BAJAR (desarrollo y CI lo ponen en 3 para probar «lleno» sin crear 30), nunca subir.
  const maxLive = Number(source.GUEST_MAX_LIVE ?? GUEST_LIMITS.maxLive);
  if (!Number.isInteger(maxLive) || maxLive < 1 || maxLive > GUEST_LIMITS.maxLive) {
    throw new Error('GUEST_MAX_LIVE debe ser un entero de 1 a 30');
  }
  const samplesDir = source.GUEST_SAMPLES_DIR ?? '/app/muestras';
  if (!samplesDir.startsWith('/')) throw new Error('GUEST_SAMPLES_DIR debe ser una ruta absoluta');
  return { accountTtlS, ...GUEST_LIMITS, maxLive, samplesDir };
}
