import { HttpException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { SessionsService } from '../auth/sessions.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { RedisService } from '../redis/redis.service.js';
import type { GuestSamples } from './guest-samples.js';

const BASE = {
  DATABASE_URL: 'postgresql://x', REDIS_URL: 'redis://x', JWT_SECRET: 'x'.repeat(32), APP_ORIGIN: 'http://localhost:3070',
  SMTP_URL: 'smtp://x:1025', MAIL_FROM: 'x@example.com', TOTP_ENCRYPTION_KEY: 'ab'.repeat(32),
};
const GUEST = { id: 'g1', isGuest: true };
const NORMAL = { id: 'u1', isGuest: false };

/** loadEnv guarda la configuración del proceso: cada caso carga el módulo de nuevo con su entorno. */
async function build(env: Record<string, string>, opts: { live?: number; samplesFail?: boolean; sessionFail?: boolean; deleteFail?: boolean } = {}) {
  vi.resetModules();
  for (const [k, v] of Object.entries({ ...BASE, ...env })) vi.stubEnv(k, v);
  const { GuestService } = await import('./guest.service.js');
  const counts: number[] = []; // lo que devuelve cada INCR, en orden
  const multi = {
    incr: vi.fn().mockReturnThis(), expire: vi.fn().mockReturnThis(), decr: vi.fn().mockReturnThis(),
    exec: vi.fn(async () => [[null, counts.shift() ?? 1]]),
  };
  const redis = { client: { multi: () => multi, decr: vi.fn() } };
  const created = { id: 'g1', email: 'invitado-x@invitado.invalid', expiresAt: new Date(), role: { name: 'usuario', level: 0 } };
  const tx = { $executeRaw: vi.fn(), user: { count: vi.fn().mockResolvedValue(opts.live ?? 0), create: vi.fn().mockResolvedValue(created) } };
  const prisma = {
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    user: { deleteMany: opts.deleteFail ? vi.fn().mockRejectedValue(new Error('base caída')) : vi.fn().mockResolvedValue({ count: 1 }) },
  };
  const tokens = { access: 'a', refresh: 'r', accessMaxAgeMs: 1, refreshMaxAgeMs: 1 };
  const sessions = { start: opts.sessionFail ? vi.fn().mockRejectedValue(new Error('base caída')) : vi.fn().mockResolvedValue(tokens) };
  const samples = {
    giveTo: vi.fn(async (_id: string, written: string[]) => {
      written.push('k1');
      if (opts.samplesFail) throw new Error('disco lleno');
    }),
    removeBytes: vi.fn(),
  };
  const service = new GuestService(
    prisma as unknown as PrismaService, redis as unknown as RedisService,
    sessions as unknown as SessionsService, samples as unknown as GuestSamples,
  );
  return { service, prisma, tx, redis, multi, counts, sessions, samples };
}

afterEach(() => vi.unstubAllEnvs());

describe('GuestService sin modo invitado', () => {
  it('entrar es 404 y no toca la base; los análisis no cobran nada', async () => {
    const { service, prisma, multi } = await build({ GUEST_MODE: 'false' });
    await expect(service.enter()).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    await service.consumeAnalysis(GUEST);
    expect(multi.incr).not.toHaveBeenCalled();
    expect(service.info()).toEqual({ enabled: false, accountHours: 0, analyses: 0 });
  });
});

describe('GuestService.enter', () => {
  it('crea un invitado con la forma que exige la base, le da sus archivos e inicia su sesión', async () => {
    const { service, tx, samples, sessions } = await build({ GUEST_MODE: 'true' });
    const before = Date.now();
    const { user } = await service.enter();
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1); // el candado: dos entradas a la vez no cuentan «29» las dos
    const data = tx.user.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ isGuest: true, roleId: 1 });
    expect(data.email).toMatch(/^invitado-[0-9a-f]{32}@invitado\.invalid$/);
    expect(data).not.toHaveProperty('passwordHash');
    expect(data.expiresAt.getTime() - before).toBeGreaterThanOrEqual(2 * 3600 * 1000 - 50);
    expect(data.expiresAt.getTime() - before).toBeLessThanOrEqual(2 * 3600 * 1000 + 1000);
    expect(samples.giveTo).toHaveBeenCalledWith('g1', expect.any(Array));
    expect(sessions.start).toHaveBeenCalledWith('g1');
    expect(user.isGuest).toBe(true);
  });

  it('dos invitados nunca comparten correo', async () => {
    const { service, tx } = await build({ GUEST_MODE: 'true' });
    await service.enter();
    await service.enter();
    const [a, b] = tx.user.create.mock.calls.map((c) => c[0].data.email);
    expect(a).not.toBe(b);
  });

  it('con 30 vivos: 503 con un mensaje que no dice cuántos hay, y sin cobrar el tope por hora', async () => {
    const { service, tx, multi } = await build({ GUEST_MODE: 'true' }, { live: 30 });
    const error = await service.enter().catch((e: HttpException) => e);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as HttpException).message).not.toMatch(/\d/);
    expect(tx.user.create).not.toHaveBeenCalled();
    expect(multi.incr).not.toHaveBeenCalled();
    // Solo cuentan los invitados VIVOS (uno vencido y sin barrer no ocupa lugar).
    expect(tx.user.count).toHaveBeenCalledWith({ where: { isGuest: true, disabledAt: null, expiresAt: { gt: expect.any(Date) } } });
  });

  it('el invitado 61 de la hora: 503 y no nace', async () => {
    const { service, tx, counts, multi } = await build({ GUEST_MODE: 'true' });
    counts.push(61);
    await expect(service.enter()).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(tx.user.create).not.toHaveBeenCalled();
    expect(multi.incr).toHaveBeenCalledWith(expect.stringMatching(/^atalaya:guest:new:\d{4}-\d\d-\d\dT\d\d$/));
    expect(multi.expire).toHaveBeenCalledWith(expect.any(String), 3600, 'NX');
  });

  it('si fallan los archivos de ejemplo, la cuenta se deshace entera y no hay sesión', async () => {
    const { service, prisma, samples, sessions } = await build({ GUEST_MODE: 'true' }, { samplesFail: true });
    await expect(service.enter()).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(prisma.user.deleteMany).toHaveBeenCalledWith({ where: { id: 'g1', isGuest: true } });
    expect(samples.removeBytes).toHaveBeenCalledWith(['k1']);
    expect(sessions.start).not.toHaveBeenCalled();
  });

  it('si falla la sesión, también se deshace (un invitado sin sesión ocuparía su lugar 2 h)', async () => {
    const { service, prisma, samples } = await build({ GUEST_MODE: 'true' }, { sessionFail: true });
    await expect(service.enter()).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(prisma.user.deleteMany).toHaveBeenCalledWith({ where: { id: 'g1', isGuest: true } });
    expect(samples.removeBytes).toHaveBeenCalledWith(['k1']);
  });

  it('si deshacer la cuenta falla, los bytes se borran igual y la respuesta sigue siendo 503', async () => {
    const { service, samples } = await build({ GUEST_MODE: 'true' }, { samplesFail: true, deleteFail: true });
    await expect(service.enter()).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(samples.removeBytes).toHaveBeenCalledWith(['k1']);
  });

  it('un invitado desactivado por el admin no cuenta como lugar ocupado', async () => {
    const { service, tx } = await build({ GUEST_MODE: 'true' });
    await service.enter();
    expect(tx.user.count).toHaveBeenCalledWith({ where: expect.objectContaining({ isGuest: true, disabledAt: null }) });
  });
});

describe('GuestService: cupos de análisis', () => {
  it('a una cuenta normal no le cobra nada', async () => {
    const { service, multi } = await build({ GUEST_MODE: 'true' });
    await expect(service.consumeAnalysis(NORMAL)).resolves.toBeNull();
    expect(multi.incr).not.toHaveBeenCalled();
  });

  it('el 6.º análisis del invitado pasa; el 7.º es 429; el contador vive lo que la cuenta', async () => {
    const { service, counts, multi } = await build({ GUEST_MODE: 'true' });
    counts.push(6, 1, 7);
    await expect(service.consumeAnalysis(GUEST)).resolves.toMatchObject({ mineKey: 'atalaya:guest:analyses:g1' });
    const error = await service.consumeAnalysis(GUEST).catch((e: HttpException) => e);
    expect((error as HttpException).getStatus()).toBe(429);
    expect((error as HttpException).message).toContain('6 análisis');
    expect(multi.expire).toHaveBeenCalledWith('atalaya:guest:analyses:g1', 7200, 'NX');
  });

  it('el análisis 201 del día entre invitados es 429 y al invitado no se le gasta su cupo', async () => {
    const { service, counts, redis } = await build({ GUEST_MODE: 'true' });
    counts.push(1, 201);
    const error = await service.consumeAnalysis(GUEST).catch((e: HttpException) => e);
    expect((error as HttpException).getStatus()).toBe(429);
    expect(redis.client.decr).toHaveBeenCalledWith('atalaya:guest:analyses:g1');
  });

  it('devolver el cupo baja los dos contadores que se cobraron; sin boleto (cuenta normal), nada', async () => {
    const { service, multi } = await build({ GUEST_MODE: 'true' });
    await service.refundAnalysis(null);
    expect(multi.decr).not.toHaveBeenCalled();
    const ticket = await service.consumeAnalysis(GUEST);
    await service.refundAnalysis(ticket);
    expect(multi.decr).toHaveBeenCalledWith('atalaya:guest:analyses:g1');
    expect(multi.decr).toHaveBeenCalledWith(expect.stringMatching(/^atalaya:guest:analyses-day:/));
  });

  it('cobrar a las 23:59:59 y devolver a las 00:00:00 (UTC) devuelve al día que cobró, no al nuevo', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-18T23:59:59.900Z'));
      const { service, multi } = await build({ GUEST_MODE: 'true' });
      const ticket = await service.consumeAnalysis(GUEST);
      vi.setSystemTime(new Date('2026-12-19T00:00:00.100Z'));
      await service.refundAnalysis(ticket);
      expect(multi.decr).toHaveBeenCalledWith('atalaya:guest:analyses-day:2026-12-18');
      expect(multi.decr).not.toHaveBeenCalledWith('atalaya:guest:analyses-day:2026-12-19');
    } finally {
      vi.useRealTimers();
    }
  });

  it('/api/demo anuncia el modo sin decir cuántos invitados hay', async () => {
    const { service } = await build({ GUEST_MODE: 'true' });
    expect(service.info()).toEqual({ enabled: true, accountHours: 2, analyses: 6 });
  });
});
