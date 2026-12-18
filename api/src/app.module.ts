import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { AdminModule } from './admin/admin-users.controller.js';
import { AnalysesModule } from './analyses/analyses.controller.js';
import { AuthGuard } from './auth/auth.guard.js';
import { AuthModule } from './auth/auth.module.js';
import { DemoModule } from './demo/demo.controller.js';
import { GuestModule } from './guest/guest.controller.js';
import { LoggingThrottlerGuard } from './security/logging-throttler.guard.js';
import { SecurityModule } from './security/security.module.js';
import { RolesGuard } from './common/auth/roles.guard.js';
import { OriginGuard } from './common/http/origin.guard.js';
import { scaled } from './common/http/throttle.js';
import { HealthModule } from './health/health.controller.js';
import { MailModule } from './mail/mail.service.js';
import { PrismaModule } from './prisma/prisma.service.js';
import { RedisModule } from './redis/redis.service.js';
import { UploadsModule } from './uploads/uploads.controller.js';

@Module({
  imports: [
    // Tope general: 60 peticiones por minuto, por IP y por ruta. Las rutas sensibles (registro, login, correo) llevan
    // su propio @Throttle más bajo. `scaled`: en PRODUCCIÓN vale exactamente 60; en desarrollo y CI se multiplica por
    // THROTTLE_SCALE, porque las suites salen de una sola IP y cada fase les suma peticiones (ver common/http/throttle.ts).
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: scaled(60) }]),
    PrismaModule,
    RedisModule,
    SecurityModule,
    MailModule,
    DemoModule,
    AuthModule,
    GuestModule,
    AdminModule,
    UploadsModule,
    AnalysesModule,
    HealthModule,
  ],
  providers: [
    // Las guardas globales corren en ESTE orden:
    // 1. origen (una petición de otro sitio no llega ni a leer la sesión; y va ANTES del tope, v1.1: si no, una
    //    página ajena podía gastar el cupo por IP de quien la visita y dejarlo una hora sin entrar),
    // 2. tope (un atacante agota su cupo antes de poder probar nada; curl no manda origen y sí cuenta),
    // 3. sesión (cerrado por defecto: sin @Public() hace falta sesión válida),
    // 4. nivel (@MinLevel: con sesión, pero sin el nivel, 403).
    { provide: APP_GUARD, useClass: OriginGuard },
    { provide: APP_GUARD, useClass: LoggingThrottlerGuard },
    { provide: APP_GUARD, useExisting: AuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule {}
