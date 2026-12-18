// v1.1 · El modo invitado (DECISIONES.md, 2026-12-18) contra el sistema VIVO. Solo corre con el modo encendido:
//   docker compose -f docker-compose.yml -f docker-compose.invitado.yml up -d api && npm run test:e2e -- invitado
// Ahí un invitado vive 120 s y caben 3 vivos (docker-compose.invitado.yml); sin el modo, esta suite se omite sola.
// Recorre: entrada de un clic, sus 4 archivos revisados por el worker, lo que NO puede (subir, 2FA, registro, correo),
// el cupo de 6 análisis, «lleno», salir = vencer, lo que el admin puede y no puede, y el barrido (fila Y bytes).
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BASE_URL, Browser } from './helpers.js';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const MAILPIT_URL = process.env.MAILPIT_URL ?? 'http://127.0.0.1:3071';
const info = await (await fetch(`${BASE_URL}/api/demo`)).json().catch(() => ({}));
const guest = info.guest ?? { enabled: false };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function filesIn(dir: '/data/uploads'): Set<string> {
  const out = execFileSync('docker', ['compose', 'exec', '-T', 'api', 'ls', '-1', dir], { cwd: REPO, encoding: 'utf8' });
  return new Set(out.split('\n').filter(Boolean));
}

/** Milisegundos hasta que venza el PRIMER invitado vivo (Infinity si no hay): para no confundir «se liberó porque
 * lo desactivé» con «se liberó porque venció justo entonces» (aquí viven 120 s). */
function soonestExpiryMs(): number {
  const q = "SELECT COALESCE(EXTRACT(EPOCH FROM min(expires_at) - now()) * 1000, -1) FROM users WHERE is_guest AND expires_at > now()";
  const out = execFileSync('docker', ['compose', 'exec', '-T', 'db', 'sh', '-c', `psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "${q}"`], { cwd: REPO, encoding: 'utf8' });
  const ms = Number(out.trim());
  return ms < 0 ? Infinity : ms;
}

/** Entra como invitado; si está lleno (de corridas anteriores), espera a que venza alguno. */
async function enterWhenRoom(): Promise<Browser> {
  for (let i = 0; i < 40; i++) {
    const browser = new Browser();
    const res = await browser.post('/api/auth/guest');
    if (res.status === 201) return browser;
    expect(res.status, JSON.stringify(res.body)).toBe(503);
    await sleep(5_000);
  }
  throw new Error('el modo invitado no tuvo lugar en 200 s');
}

async function asAdmin(): Promise<Browser> {
  const admin = new Browser();
  expect((await admin.post('/api/auth/login', { email: 'admin@example.com', password: 'TestOnly123!' })).status).toBe(200);
  return admin;
}

describe.skipIf(!guest.enabled)('v1.1 · modo invitado (sistema vivo)', () => {
  let me: Browser;
  let profile: { id: string; email: string; expiresAt: string; isGuest: boolean; role: { level: number } };
  let enteredAt = 0;

  beforeAll(async () => {
    me = await enterWhenRoom();
    enteredAt = Date.now();
    profile = (await me.get('/api/auth/me')).body;
  }, 220_000);

  it('/api/demo anuncia el modo y su vida, sin decir cuántos invitados hay', () => {
    expect(guest).toEqual({ enabled: true, accountHours: 120 / 3600, analyses: 6 });
    expect(info.enabled).toBe(false); // nunca junto con la demo de 24 h
  });

  it('entra de un clic: cuenta de invitado, nivel 0, correo que no entrega y fecha de borrado', () => {
    expect(profile.isGuest).toBe(true);
    expect(profile.role.level).toBe(0);
    expect(profile.email).toMatch(/^invitado-[0-9a-f]{32}@invitado\.invalid$/);
    expect(Math.abs(new Date(profile.expiresAt).getTime() - enteredAt - 120_000)).toBeLessThan(10_000);
  });

  it('sus 4 archivos de ejemplo los revisa el worker de siempre y quedan aceptados', async () => {
    let items: { status: string; displayName: string }[] = [];
    for (let i = 0; i < 90; i++) {
      items = (await me.get('/api/uploads')).body.items;
      if (items.length === 4 && items.every((u) => u.status === 'accepted')) break;
      await sleep(500);
    }
    expect(items.map((u) => u.displayName).sort()).toEqual(['cafe-gastos.csv', 'cafe-ventas-sucio.csv', 'cfdi-cafe.zip', 'reporte-ventas.pdf']);
    expect(items.every((u) => u.status === 'accepted')).toBe(true);
  }, 60_000);

  it('no puede subir ni activar el 2FA (403 en la API, no solo en la pantalla)', async () => {
    const form = new FormData();
    form.append('file', new File([new Uint8Array(Buffer.from('fecha,importe\n2026-01-01,1\n'))], 'mio.csv'));
    expect((await me.postForm('/api/uploads', form)).status).toBe(403);
    expect((await me.post('/api/auth/2fa/setup', { password: 'cualquier cosa larga' })).status).toBe(403);
  });

  it('con el modo invitado el registro público no existe (404)', async () => {
    const anon = new Browser();
    expect((await anon.post('/api/auth/register', { email: 'nuevo@example.com', password: 'una frase larga de prueba' })).status).toBe(404);
    expect((await anon.post('/api/auth/verify-email', { token: 'a'.repeat(43) })).status).toBe(404);
  });

  it('nunca le llega un correo: «olvidé mi contraseña» responde igual y no sale nada a su dirección', async () => {
    expect((await new Browser().post('/api/auth/forgot-password', { email: profile.email })).status).toBe(202);
    await sleep(7_000); // el despachador manda la bandeja cada 5 s
    const query = encodeURIComponent(`to:"${profile.email}"`);
    const found = await (await fetch(`${MAILPIT_URL}/api/v1/search?query=${query}`)).json();
    expect(found.messages_count ?? found.messages?.length ?? 0).toBe(0);
  }, 20_000);

  it('6 análisis (borrar uno NO devuelve el cupo); el 7.º es 429', async () => {
    const uploadId = (await me.get('/api/uploads')).body.items.find((u: { displayName: string }) => u.displayName === 'cafe-gastos.csv').id;
    for (let i = 1; i <= 6; i++) {
      const res = await me.post('/api/analyses', { uploadId, kind: 'expenses' });
      expect(res.status, `análisis ${i}: ${JSON.stringify(res.body)}`).toBe(202);
      if (i < 6) await me.delete(`/api/analyses/${res.body.id}`);
    }
    const over = await me.post('/api/analyses', { uploadId, kind: 'expenses' });
    expect(over.status).toBe(429);
    expect(over.body.message).toContain('6 análisis');
  });

  it('el admin lo ve marcado y activo; no puede cambiarle el rol (409); sí desactivarlo, y eso lo corta', async () => {
    const other = await enterWhenRoom();
    const otherId = (await other.get('/api/auth/me')).body.id;
    const admin = await asAdmin();
    const row = (await admin.get(`/api/admin/users/${otherId}`)).body;
    expect(row).toMatchObject({ isGuest: true, status: 'active' });
    expect((await admin.patch(`/api/admin/users/${otherId}/role`, { roleName: 'staff' })).status).toBe(409);
    expect((await admin.post(`/api/admin/users/${otherId}/disable`)).status).toBe(200);
    expect((await other.get('/api/auth/me')).status).toBe(401);
  }, 220_000);

  it('lleno: con 3 vivos, 503 sin cifras; al salir uno, su cuenta vence y hay lugar al instante', async () => {
    const mine: Browser[] = [];
    let full: { status: number; body: { message: string } } | null = null;
    for (let i = 0; i < 4 && !full; i++) {
      const browser = new Browser();
      const res = await browser.post('/api/auth/guest');
      if (res.status === 201) mine.push(browser);
      else full = res;
    }
    expect(full?.status).toBe(503);
    expect(full?.body.message).not.toMatch(/\d/);
    expect(mine.length).toBeGreaterThan(0); // al menos uno entró en esta prueba: el que va a salir
    expect((await mine[0].post('/api/auth/logout')).status).toBe(204);
    expect((await new Browser().post('/api/auth/guest')).status).toBe(201);
  });

  it('lleno: el admin desactiva a un invitado y su lugar queda libre al instante', async () => {
    const admin = await asAdmin();
    let abuser: Browser | null = null;
    for (let round = 0; round < 10; round++) {
      // Llena; el ÚLTIMO que entra es el que se desactiva (el más nuevo, el que vence al final).
      for (let i = 0; i < 4; i++) {
        const browser = new Browser();
        if ((await browser.post('/api/auth/guest')).status !== 201) break;
        abuser = browser;
      }
      // Si alguien vence en los próximos 15 s, no se sabría si el lugar lo liberó desactivar o vencer: se espera.
      if (abuser && soonestExpiryMs() >= 15_000) break;
      await sleep(Math.min(soonestExpiryMs(), 60_000) + 500);
    }
    expect(abuser).not.toBeNull();
    expect(soonestExpiryMs()).toBeGreaterThanOrEqual(15_000);
    expect((await new Browser().post('/api/auth/guest')).status).toBe(503); // lleno, y nadie vence pronto
    const abuserId = (await abuser!.get('/api/auth/me')).body.id;
    expect((await admin.post(`/api/admin/users/${abuserId}/disable`)).status).toBe(200);
    expect((await new Browser().post('/api/auth/guest')).status).toBe(201);
  }, 220_000);

  it('entrar como invitado desde un navegador con sesión cierra la sesión anterior (no queda huérfana)', async () => {
    // Con una cuenta normal: su sesión dura 7 días, así que si el refresh viejo da 401 es porque se cerró, no porque
    // haya vencido mientras se esperaba lugar (un invitado aquí vive 120 s).
    const browser = new Browser();
    expect((await browser.post('/api/auth/login', { email: 'usuario@example.com', password: 'TestOnly123!' })).status).toBe(200);
    const old = browser.snapshot();
    let status = 0;
    for (let i = 0; i < 40 && status !== 201; i++) {
      status = (await browser.post('/api/auth/guest')).status;
      if (status !== 201) await sleep(5_000);
    }
    expect(status).toBe(201);
    expect((await browser.get('/api/auth/me')).body.isGuest).toBe(true);
    const leftover = new Browser();
    old.forEach((v, k) => leftover.cookies.set(k, v));
    expect((await leftover.post('/api/auth/refresh')).status).toBe(401); // la sesión normal ya no existe
  }, 220_000);

  it('el barrido se lo lleva con todo lo suyo: la fila y los bytes del disco', async () => {
    const before = filesIn('/data/uploads');
    expect((await me.post('/api/auth/logout')).status).toBe(204);
    const admin = await asAdmin();
    // Cada media vida (60 s) corre el barrido; se espera a que la fila desaparezca.
    let status = 200;
    for (let i = 0; i < 40 && status !== 404; i++) {
      await sleep(3_000);
      status = (await admin.get(`/api/admin/users/${profile.id}`)).status;
    }
    expect(status).toBe(404);
    const after = filesIn('/data/uploads');
    expect(after.size).toBeLessThan(before.size); // sus 4 archivos ya no están en el volumen
  }, 150_000);
});
