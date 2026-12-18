// P-3 · «Solo vale la última lectura pedida» en las pantallas que se releen solas (sondeo), con prueba DETERMINISTA.
// No se espera a que la red tenga mala suerte: se fabrica. La 1.ª lectura dice «sigue trabajando» (arranca el sondeo);
// la 2.ª dice lo mismo, pero se RETIENE hasta que la 3.ª (la verdad: ya terminó) llegó y se pintó; entonces se entrega
// la 2.ª, vieja. Sin el arreglo, la pantalla vuelve a «trabajando»; con él, la respuesta vieja se descarta.
// (/admin tiene la suya en admin-flow.spec.ts. «Seguridad» usa el mismo ayudante, pero sus relecturas solo salen de
// activar o desactivar el 2FA, una tras otra: no hay dos en vuelo que se puedan fabricar sin un segundo disparador.)
import { expect, type Page, test } from '@playwright/test';

async function loginAs(page: Page, role: string) {
  await page.goto('/login');
  await page.getByLabel('Correo').fill(`${role}@example.com`);
  await page.getByLabel('Contraseña').fill('TestOnly123!');
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByRole('heading', { name: 'Mi cuenta' })).toBeVisible();
}

type Json = Record<string, unknown>;

/**
 * Intercepta `path`: lecturas 1 y 2 con `stale(cuerpo real)`, la 2 retenida hasta que pasa la 3. Devuelve `{ delivered }`,
 * «ya se entregó la vieja», DENTRO de un objeto: una función async que devuelve una promesa la desenvuelve, y esperaría
 * a la entrega antes de abrir siquiera la pantalla.
 */
async function staleSecondRead(page: Page, path: string, stale: (body: Json) => Json): Promise<{ delivered: Promise<void> }> {
  let reads = 0;
  let releaseOld = () => {};
  const newerDone = new Promise<void>((done) => (releaseOld = done));
  let oldDone = () => {};
  const oldDelivered = new Promise<void>((done) => (oldDone = done));
  // Por la RUTA exacta (no un patrón con «?», que en un glob no significa lo mismo que en una URL).
  await page.route((url) => url.pathname === path, async (route) => {
    const turn = ++reads;
    const response = await route.fetch();
    if (turn > 2) {
      await route.fulfill({ response });
      if (turn === 3) setTimeout(releaseOld, 300); // la nueva ya se pintó
      return;
    }
    const json = stale((await response.json()) as Json);
    if (turn === 2) await newerDone;
    await route.fulfill({ response, json });
    if (turn === 2) oldDone();
  });
  return { delivered: oldDelivered };
}

/** Lo que diga la pantalla 300 ms después de entregar la respuesta vieja tiene que seguir siendo la verdad. */
async function stillTrue(page: Page, old: { delivered: Promise<void> }, check: () => Promise<void>) {
  await old.delivered;
  await page.waitForTimeout(300);
  await check();
}

test.describe.configure({ mode: 'serial' });

test.describe('P-3 · una relectura vieja no pisa a la nueva', () => {
  let page: Page;
  let uploadId = '';
  let analysisId = '';

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    await loginAs(page, 'usuario');
    // Un archivo aceptado y un análisis esperando columnas. `page.request` comparte las cookies de la página; el
    // Origin va a mano porque fuera del navegador nadie lo pone (y la API rechaza un POST sin él).
    const api = page.request;
    const origin = new URL(page.url()).origin;
    const up = await api.post('/api/uploads', {
      headers: { origin },
      multipart: { file: { name: 'relectura.csv', mimeType: 'text/csv', buffer: Buffer.from('fecha,importe\n2026-01-01,10\n2026-01-02,12\n2026-01-03,9\n') } },
    });
    expect(up.status(), await up.text()).toBe(202);
    uploadId = (await up.json()).id;
    await expect.poll(async () => (await (await api.get(`/api/uploads/${uploadId}`)).json()).status, { timeout: 30_000 }).toBe('accepted');
    const an = await api.post('/api/analyses', { headers: { origin }, data: { uploadId } });
    expect(an.status(), await an.text()).toBe(202);
    analysisId = (await an.json()).id;
    await expect.poll(async () => (await (await api.get(`/api/analyses/${analysisId}`)).json()).status, { timeout: 30_000 }).toBe('awaiting_mapping');
  });

  test.afterAll(async () => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    if (uploadId) await page.request.delete(`/api/uploads/${uploadId}`, { headers: { origin: new URL(page.url()).origin } });
    await page.close();
  });

  test('Mis archivos: el archivo sigue «aceptado»', async () => {
    const asQueued = (b: Json) => ({ ...b, items: (b.items as Json[]).map((u) => ({ ...u, status: 'queued', checkedAt: null })) });
    const old = await staleSecondRead(page, '/api/uploads', asQueued);
    await page.goto('/archivos');
    const row = page.getByRole('row').filter({ hasText: 'relectura.csv' });
    await expect(row.getByText('aceptado')).toBeVisible({ timeout: 15_000 });
    await stillTrue(page, old, () => expect(row.getByText('aceptado')).toBeVisible({ timeout: 1 }));
    await page.unrouteAll({ behavior: 'wait' });
  });

  test('Mis análisis: el análisis sigue «espera tus columnas»', async () => {
    const asPreviewing = (b: Json) => ({ ...b, items: (b.items as Json[]).map((a) => ({ ...a, status: 'previewing' })) });
    const old = await staleSecondRead(page, '/api/analyses', asPreviewing);
    await page.goto('/analisis');
    const chip = page.getByRole('row').filter({ hasText: 'relectura.csv' }).locator('.chip');
    await expect(chip).toHaveText('espera tus columnas', { timeout: 15_000 });
    await stillTrue(page, old, () => expect(chip).toHaveText('espera tus columnas', { timeout: 1 }));
    await page.unrouteAll({ behavior: 'wait' });
  });

  test('Un análisis: el formulario de columnas no vuelve a «Leyendo el archivo…»', async () => {
    const old = await staleSecondRead(page, `/api/analyses/${analysisId}`, (b) => ({ ...b, status: 'previewing' }));
    await page.goto(`/analisis/${analysisId}`);
    const heading = page.getByRole('heading', { name: '¿Qué columna es cada dato?' });
    await expect(heading).toBeVisible({ timeout: 15_000 });
    await stillTrue(page, old, () => expect(heading).toBeVisible({ timeout: 1 }));
    await page.unrouteAll({ behavior: 'wait' });
  });
});
