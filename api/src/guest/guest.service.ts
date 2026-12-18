// v1.1 · El modo invitado (DECISIONES.md, 2026-12-18): entrar de un clic, sin registro, sin subidas y sin correo,
// con datos de ejemplo. Aquí viven la entrada (con sus topes) y los cupos de análisis. Sin GUEST_MODE, todo es 404 o «sí».
import { HttpException, HttpStatus, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { PublicUser } from '../auth/auth.service.js';
import type { SessionCookies } from '../auth/cookies.js';
import { SessionsService } from '../auth/sessions.service.js';
import { loadEnv } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RedisService } from '../redis/redis.service.js';
import { newGuestEmail } from './guest-email.js';
import { GuestSamples } from './guest-samples.js';

/** Fila fija «usuario» (nivel 0) de la primera migración; el CHECK de la base exige este rol a un invitado. */
const USER_ROLE_ID = 1;
const DAY_S = 24 * 60 * 60;
/** Lleno: no dice cuántos hay ni cuánto falta (eso sería un medidor para quien quiera llenarlo). */
export const GUEST_FULL = 'El modo invitado está lleno en este momento. Vuelve a intentarlo en un rato.';

/** Lo que se cobró, para devolver EXACTAMENTE eso (la llave del día puede cambiar entre cobrar y devolver). */
export interface AnalysisTicket {
  mineKey: string;
  dayKey: string;
}

export interface GuestInfo {
  enabled: boolean;
  accountHours: number;
  analyses: number;
}

@Injectable()
export class GuestService {
  private readonly config = loadEnv().guest;
  private readonly log = new Logger('Invitado');

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly sessions: SessionsService,
    private readonly samples: GuestSamples,
  ) {}

  get enabled(): boolean {
    return this.config !== null;
  }

  info(): GuestInfo {
    const c = this.config;
    return c ? { enabled: true, accountHours: c.accountTtlS / 3600, analyses: c.analysesPerGuest } : { enabled: false, accountHours: 0, analyses: 0 };
  }

  /** Crea la cuenta, le da sus archivos de ejemplo e inicia su sesión. El tope por IP lo pone el limitador de la ruta. */
  async enter(): Promise<{ tokens: SessionCookies; user: PublicUser }> {
    const c = this.config;
    if (!c) throw new NotFoundException();
    const now = Date.now();
    const user = await this.prisma.$transaction(async (tx) => {
      // Candado: dos entradas a la vez no pueden contar «29» las dos y pasar (mismo patrón que la demo).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('guest:accounts', 0))`;
      // Un invitado desactivado por el admin ya no ocupa lugar (si no, desactivar a quien llena el demo no servía).
      const live = await tx.user.count({ where: { isGuest: true, disabledAt: null, expiresAt: { gt: new Date(now) } } });
      if (live >= c.maxLive) throw new ServiceUnavailableException(GUEST_FULL);
      // El tope por hora se cobra SOLO si hay lugar; si se pasa, la transacción se deshace y no nace nadie.
      if ((await this.count(`atalaya:guest:new:${new Date(now).toISOString().slice(0, 13)}`, 3600)) > c.newPerHour) {
        throw new ServiceUnavailableException(GUEST_FULL);
      }
      return tx.user.create({
        data: { email: newGuestEmail(), isGuest: true, roleId: USER_ROLE_ID, expiresAt: new Date(now + c.accountTtlS * 1000) },
        select: { id: true, email: true, expiresAt: true, role: { select: { name: true, level: true } } },
      });
    });

    const written: string[] = [];
    try {
      await this.samples.giveTo(user.id, written);
      const tokens = await this.sessions.start(user.id);
      return { tokens, user: { ...user, isGuest: true } };
    } catch (error) {
      // Una cuenta de invitado sin sus datos (o sin sesión) no sirve para nada: se deshace entera (filas en cascada,
      // luego bytes). El log dice QUÉ falló (el tipo, sin datos), para que el operador no vea solo 503 mudos.
      this.log.error(`No se pudo preparar una cuenta de invitado: ${error instanceof Error ? error.name : 'error'}`);
      try {
        await this.prisma.user.deleteMany({ where: { id: user.id, isGuest: true } });
      } catch {
        // Si la base tampoco responde, la cuenta vence sola y el barrido la termina; los bytes se quitan igual.
        this.log.error('No se pudo deshacer la cuenta de invitado a medias; el barrido la quitará al vencer.');
      } finally {
        await this.samples.removeBytes(written);
      }
      throw new ServiceUnavailableException('No se pudo preparar la cuenta de invitado; intenta de nuevo.');
    }
  }

  /**
   * Gasta un análisis del invitado (6 en toda su vida) y uno del día entre todos (200). Borrar un análisis no devuelve
   * nada; si el análisis no llega a crearse, `refundAnalysis` con el boleto que devuelve. A una cuenta normal no le
   * cobra nada (boleto null).
   */
  async consumeAnalysis(user: { id: string; isGuest: boolean }): Promise<AnalysisTicket | null> {
    const c = this.config;
    if (!c || !user.isGuest) return null;
    const ticket = { mineKey: this.mineKey(user.id), dayKey: this.dayKey() };
    const mine = await this.count(ticket.mineKey, c.accountTtlS);
    if (mine > c.analysesPerGuest) {
      throw new HttpException(`Como invitado puedes hacer ${c.analysesPerGuest} análisis: llegaste al tope.`, HttpStatus.TOO_MANY_REQUESTS);
    }
    const today = await this.count(ticket.dayKey, DAY_S);
    if (today > c.analysesPerDay) {
      await this.redis.client.decr(ticket.mineKey); // no fue culpa suya: no pierde su cupo
      throw new HttpException('Por hoy se acabaron los análisis de invitado. Vuelve mañana.', HttpStatus.TOO_MANY_REQUESTS);
    }
    return ticket;
  }

  /** Devuelve a las MISMAS llaves que cobró: cobrar a las 23:59:59 y devolver a las 00:00:00 no descuadra el día nuevo. */
  async refundAnalysis(ticket: AnalysisTicket | null): Promise<void> {
    if (!ticket) return;
    await this.redis.client.multi().decr(ticket.mineKey).decr(ticket.dayKey).exec();
  }

  /** INCR atómico con vigencia puesta UNA vez (NX): el contador nunca es eterno ni se reinicia con cada uso. */
  private async count(key: string, ttlS: number): Promise<number> {
    const [[, value]] = (await this.redis.client.multi().incr(key).expire(key, ttlS, 'NX').exec()) as [[null, number]];
    return value;
  }

  private mineKey(userId: string): string {
    return `atalaya:guest:analyses:${userId}`;
  }

  private dayKey(): string {
    return `atalaya:guest:analyses-day:${new Date().toISOString().slice(0, 10)}`;
  }
}
