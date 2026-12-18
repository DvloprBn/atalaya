import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Prisma } from '../generated/prisma/client.js';
import { MailService } from '../mail/mail.service.js';
import { loadEnv } from '../config/env.js';
import { isExpired } from '../demo/account-expiry.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SecurityLog } from '../security/security-log.service.js';
import { sessionsClosed } from './emails.js';
import type { SessionCookies } from './cookies.js';
import { newOpaqueToken, sha256 } from './tokens.js';

// Dos tokens (ver docs/GUIA_RECORRIDO.md, capítulo v0.2):
// - ACCESO: JWT de 10 minutos. Viaja en cada petición. Dice quién eres y en qué sesión.
// - REFRESH: token opaco que sirve UNA vez para pedir un acceso nuevo. Se rota en cada uso.
const ACCESS_TTL_S = 10 * 60;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // vida absoluta de una sesión
const REUSE_GRACE_MS = 10_000;

export type RevokeReason = 'logout' | 'password_reset' | 'reuse_detected' | 'account_disabled' | 'two_factor_changed';

export interface AccessClaims {
  sub: string; // id del usuario
  sid: string; // id de la sesión
  typ: 'access';
}

type Tx = Prisma.TransactionClient;

@Injectable()
export class SessionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly security: SecurityLog,
    private readonly mail: MailService,
  ) {}

  /** Inicia sesión: crea la sesión y su primer par de tokens. */
  async start(userId: string): Promise<SessionCookies> {
    const session = await this.prisma.session.create({
      data: { userId, expiresAt: new Date(Date.now() + SESSION_TTL_MS) },
    });
    return this.issue(this.prisma, session.id, userId, session.expiresAt);
  }

  /** Cambia un refresh por un par nuevo. null = no se puede (la API responde 401). */
  async rotate(refresh: string, ip?: string): Promise<SessionCookies | null> {
    const token = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: sha256(refresh) },
      include: { session: { include: { user: { select: { disabledAt: true, expiresAt: true } } } } },
    });
    if (!token) return null;
    const { session } = token;
    if (session.revokedAt || session.expiresAt <= new Date() || session.user.disabledAt || isExpired(session.user)) return null;

    if (token.rotatedAt) {
      await this.handleReuse(token.sessionId, session.userId, token.rotatedAt, ip);
      return null;
    }

    return this.prisma.$transaction(async (tx) => {
      // Consumo ATÓMICO (lección 63, regla 5): solo una petición puede ganar este token.
      const claimed = await tx.refreshToken.updateMany({
        where: { id: token.id, rotatedAt: null },
        data: { rotatedAt: new Date() },
      });
      // Perdió una carrera legítima (dos pestañas a la vez): 401 sin castigo.
      if (claimed.count !== 1) return null;
      return this.issue(tx, session.id, session.userId, session.expiresAt);
    });
  }

  /**
   * Cierra la sesión dueña de este refresh (logout). v1.1: si es de un invitado, su cuenta vence en ese momento
   * (nadie puede volver a entrar a ella: no tiene contraseña) y el barrido se lleva sus datos en la próxima vuelta.
   */
  async revokeByRefresh(refresh: string, reason: RevokeReason): Promise<void> {
    const token = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: sha256(refresh) },
      select: { sessionId: true, session: { select: { userId: true, user: { select: { isGuest: true } } } } },
    });
    if (!token) return;
    // Juntas o ninguna: una sesión cerrada con la cuenta de invitado aún viva ocuparía su lugar 2 h sin dueño.
    await this.prisma.$transaction(async (tx) => {
      await this.revoke(token.sessionId, reason, tx);
      if (!token.session.user.isGuest) return;
      // Condicionado a «sigue viva»: nunca mueve hacia adelante una fecha que ya pasó.
      await tx.user.updateMany({
        where: { id: token.session.userId, isGuest: true, expiresAt: { gt: new Date() } },
        data: { expiresAt: new Date() },
      });
    });
  }

  async revoke(sessionId: string, reason: RevokeReason, tx: Tx = this.prisma): Promise<void> {
    await tx.session.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: reason },
    });
  }

  /** `exceptSessionId`: la sesión desde la que se hace el cambio (activar 2FA) no se cierra a sí misma. */
  async revokeAllForUser(userId: string, reason: RevokeReason, tx: Tx = this.prisma, exceptSessionId?: string): Promise<void> {
    await tx.session.updateMany({
      where: { userId, revokedAt: null, ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}) },
      data: { revokedAt: new Date(), revokedReason: reason },
    });
  }

  // Un refresh YA ROTADO volvió a aparecer: o es una carrera entre pestañas, o alguien lo robó.
  // "Gracia con evidencia" (lección 63, regla 3): solo es carrera si se rotó hace menos de
  // 10 s Y su sucesor DIRECTO (el token que nació al rotarlo) sigue sin usarse. Si la cadena
  // ya avanzó (r1 → r2 → r3) y reaparece r1, es robo aunque r3 esté vivo.
  // Ante robo se cierran TODAS las sesiones de la cuenta: el ladrón y la víctima vuelven a
  // entrar con contraseña, y solo la víctima la tiene.
  private async handleReuse(sessionId: string, userId: string, rotatedAt: Date, ip?: string): Promise<void> {
    const recent = Date.now() - rotatedAt.getTime() < REUSE_GRACE_MS;
    const successor = recent
      ? await this.prisma.refreshToken.findFirst({
          where: { sessionId, createdAt: { gte: rotatedAt } },
          orderBy: { createdAt: 'asc' },
          select: { rotatedAt: true },
        })
      : null;
    const isRace = successor !== null && successor.rotatedAt === null;
    if (isRace) return;
    await this.revokeAllForUser(userId, 'reuse_detected');
    await this.security.record('refresh_reuse', { userId, ip });
    // A la víctima se le AVISA (S-7): sin esto, sus sesiones se cierran y no sabe por qué ni que
    // alguien tuvo su token. La sesión ya está cerrada: el aviso no abre nada.
    const owner = await this.prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
    if (owner) await this.mail.enqueue(owner.email, sessionsClosed(`${loadEnv().appOrigin}/olvide`));
  }

  private async issue(tx: Tx, sessionId: string, userId: string, expiresAt: Date): Promise<SessionCookies> {
    const refresh = newOpaqueToken();
    await tx.refreshToken.create({ data: { sessionId, tokenHash: sha256(refresh) } });
    const claims: AccessClaims = { sub: userId, sid: sessionId, typ: 'access' };
    const access = await this.jwt.signAsync(claims, { expiresIn: ACCESS_TTL_S });
    return {
      access,
      refresh,
      accessMaxAgeMs: ACCESS_TTL_S * 1000,
      refreshMaxAgeMs: expiresAt.getTime() - Date.now(),
    };
  }
}
