// v1.1 · Los datos de ejemplo de un invitado. No hay atajo: cada archivo entra como una SUBIDA normal (fila «en cola»,
// bytes en el volumen con nombre generado, mensaje en el stream) y el worker de siempre lo revisa igual que a cualquier
// otro. Así el invitado ve el sistema real, con su revisión, sus rechazos y sus análisis, sin poder subir nada propio.
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadEnv } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RedisService } from '../redis/redis.service.js';
import { checkSignature, type UploadKind } from '../uploads/file-signature.js';
import { UploadStorage } from '../uploads/upload-storage.js';
import { UPLOAD_STREAM } from '../uploads/uploads.service.js';

/** Los 4 que se muestran (ver datos-ejemplo/README.md): ventas con suciedad sembrada, gastos, CFDI y un PDF. */
export const SAMPLE_FILES = ['cafe-ventas-sucio.csv', 'cafe-gastos.csv', 'cfdi-cafe.zip', 'reporte-ventas.pdf'] as const;

interface Sample {
  name: string;
  kind: UploadKind;
  bytes: Buffer;
  sha256: string;
}

@Injectable()
export class GuestSamples implements OnModuleInit {
  private readonly log = new Logger('Invitado');
  private readonly config = loadEnv().guest;
  private samples: Sample[] = [];

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly storage: UploadStorage,
  ) {}

  /**
   * Se leen UNA vez al arrancar (≈ 2 MB) y pasan por la misma revisión de firma que una subida. Con el modo invitado
   * encendido y sin muestras, la API no arranca: mejor un error claro hoy que invitados con la cuenta vacía.
   */
  async onModuleInit() {
    if (!this.config) return;
    const dir = this.config.samplesDir;
    for (const name of SAMPLE_FILES) {
      const bytes = await readFile(join(dir, name)).catch(() => {
        throw new Error(`Modo invitado: falta ${name} en GUEST_SAMPLES_DIR (corre scripts/preparar-ejemplos.sh)`);
      });
      const verdict = checkSignature(name, bytes);
      if (!verdict.ok) throw new Error(`Modo invitado: ${name} no pasa la revisión de firma (${verdict.message})`);
      this.samples.push({ name, kind: verdict.kind, bytes, sha256: createHash('sha256').update(bytes).digest('hex') });
    }
    this.log.log(`Modo invitado: ${this.samples.length} archivos de ejemplo listos.`);
  }

  /**
   * Deja los archivos de ejemplo en la cuenta y los encola. Si algo falla a la mitad, lanza el error: quien llama
   * borra la cuenta entera (la cascada se lleva las filas) y los bytes que ya se escribieron (`written`).
   */
  async giveTo(userId: string, written: string[]): Promise<void> {
    for (const sample of this.samples) {
      const storageKey = randomUUID().replaceAll('-', ''); // el nombre en disco lo pone el servidor, como siempre
      await this.storage.save(storageKey, sample.bytes);
      written.push(storageKey);
      const upload = await this.prisma.upload.create({
        data: {
          ownerId: userId,
          kind: sample.kind,
          displayName: sample.name,
          sizeBytes: sample.bytes.length,
          sha256: sample.sha256,
          storageKey,
        },
      });
      await this.redis.client.xadd(UPLOAD_STREAM, 'MAXLEN', '~', 10_000, '*', 'id', upload.id);
    }
  }

  /** Para deshacer una cuenta a medias: borrar lo que no existe no falla. */
  async removeBytes(keys: string[]): Promise<void> {
    for (const key of keys) await this.storage.remove(key).catch(() => this.log.warn('No se pudo borrar una muestra a medias'));
  }
}
