// v1.1 · El modo invitado (DECISIONES.md, 2026-12-18): entrar de un clic, sin registro, sin subidas y sin correo,
// con datos de ejemplo. Aquí viven la entrada (con sus topes) y los cupos de análisis. Sin GUEST_MODE, todo es 404 o «sí».
import { HttpException, HttpStatus, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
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

export interface GuestInfo {
  enabled: boolean;
  accountHours: number;
  analyses: number;
}

@Injectable()
export class GuestService {
  private readonly config = loadEnv().guest;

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
      const live = await tx.user.count({ where: { isGuest: true, expiresAt: { gt: new Date(now) } } });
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
    } catch {
      // Una cuenta de invitado sin sus datos no sirve para nada: se deshace entera (filas en cascada, luego bytes).
      await this.prisma.user.deleteMany({ where: { id: user.id, isGuest: true } });
      await this.samples.removeBytes(written);
      throw new ServiceUnavailableException('No se pudo preparar la cuenta de invitado; intenta de nuevo.');
    }
    const tokens = await this.sessions.start(user.id);
    return { tokens, user: { ...user, isGuest: true } };
  }

  /**
   * Gasta un análisis del invitado (6 en toda su vida) y uno del día entre todos (200). Borrar un análisis no devuelve
   * nada; si el análisis no llega a crearse, `refundAnalysis`. A una cuenta normal no le cobra nada.
   */
  async consumeAnalysis(user: { id: string; isGuest: boolean }): Promise<void> {
    const c = this.config;
    if (!c || !user.isGuest) return;
    const mine = await this.count(this.mineKey(user.id), c.accountTtlS);
    if (mine > c.analysesPerGuest) {
      throw new HttpException(`Como invitado puedes hacer ${c.analysesPerGuest} análisis: llegaste al tope.`, HttpStatus.TOO_MANY_REQUESTS);
    }
    const today = await this.count(this.dayKey(), DAY_S);
    if (today > c.analysesPerDay) {
      await this.redis.client.decr(this.mineKey(user.id)); // no fue culpa suya: no pierde su cupo
      throw new HttpException('Por hoy se acabaron los análisis de invitado. Vuelve mañana.', HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  async refundAnalysis(user: { id: string; isGuest: boolean }): Promise<void> {
    if (!this.config || !user.isGuest) return;
    await this.redis.client.multi().decr(this.mineKey(user.id)).decr(this.dayKey()).exec();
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
