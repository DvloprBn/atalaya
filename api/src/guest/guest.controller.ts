import { Controller, Global, HttpCode, Module, Post, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { AuthModule } from '../auth/auth.module.js';
import { setSessionCookies } from '../auth/cookies.js';
import { Public } from '../common/auth/public.decorator.js';
import { scaled } from '../common/http/throttle.js';
import { UploadStorage } from '../uploads/upload-storage.js';
import { GuestSamples } from './guest-samples.js';
import { GuestService } from './guest.service.js';

const HOUR = 60 * 60_000;

@Controller('auth')
export class GuestController {
  constructor(private readonly guest: GuestService) {}

  // Público y sin cuerpo: es la puerta de un clic. 3 entradas por IP cada hora (aprobado el 2026-12-18); los topes
  // globales (30 vivos, 60 por hora) los cobra el servicio. Pasa por la guarda de origen como todo POST: otro sitio
  // no puede crear invitados con el navegador de un visitante.
  @Public()
  @Throttle({ default: { limit: scaled(3), ttl: HOUR } })
  @Post('guest')
  @HttpCode(201)
  async enter(@Res({ passthrough: true }) res: Response) {
    const { tokens, user } = await this.guest.enter();
    setSessionCookies(res, tokens);
    return { user };
  }
}

// Global: los análisis cobran su cupo y `/api/demo` anuncia el modo.
@Global()
@Module({
  imports: [AuthModule], // SessionsService: el invitado entra con una sesión como cualquiera
  controllers: [GuestController],
  providers: [GuestService, GuestSamples, UploadStorage],
  exports: [GuestService],
})
export class GuestModule {}
