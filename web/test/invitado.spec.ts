// v1.1 · El modo invitado en Chrome real. Solo con el modo encendido (docker-compose.invitado.yml: 120 s y 3 vivos);
// fuera de él se omite. Recorre lo que ve un visitante anónimo: un clic en la portada, sus datos de ejemplo revisados
// por el worker, lo que no se le ofrece (subir, seguridad, registro), un análisis completo y salir.
import { expect, test } from '@playwright/test';

const BASE = process.env.ATALAYA_URL ?? 'http://localhost:3070';

test.describe.configure({ mode: 'serial' });

test.describe('Modo invitado', () => {
  test.beforeAll(async () => {
    const info = await (await fetch(`${BASE}/api/demo`)).json().catch(() => ({}));
    test.skip(!info.guest?.enabled, 'Sin el modo invitado encendido (GUEST_MODE) no hay nada que ver aquí.');
  });

  test('portada → un clic → datos de ejemplo → análisis terminado → salir', async ({ page }) => {
    // 1. La portada ofrece la entrada y ya no ofrece crear cuenta. Si está lleno (otras corridas), se espera.
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Crear una cuenta' })).toHaveCount(0);
    for (let i = 0; i < 40 && !page.url().endsWith('/archivos'); i++) {
      await page.getByRole('button', { name: 'Entrar como invitado' }).click();
      await page.waitForTimeout(i === 0 ? 1_500 : 5_000);
    }
    await page.waitForURL(/\/archivos$/);

    // 2. El aviso fijo es el del invitado; no hay formulario de subida ni enlace a Seguridad; el correo sintético no se muestra.
    await expect(page.getByTestId('demo-banner')).toContainText('Sesión de invitado');
    await expect(page.getByTestId('guest-files')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Subir' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Seguridad', exact: true })).toHaveCount(0);
    await expect(page.getByText('invitado.invalid')).toHaveCount(0);

    // 3. Sus 4 archivos los revisa el worker y quedan aceptados sin recargar.
    for (const name of ['cafe-ventas-sucio.csv', 'cafe-gastos.csv', 'cfdi-cafe.zip', 'reporte-ventas.pdf']) {
      await expect(page.getByRole('row').filter({ hasText: name }).getByText('aceptado')).toBeVisible({ timeout: 30_000 });
    }

    // 4. Un análisis completo de los gastos: vista previa → columnas sugeridas → terminado.
    await page.getByRole('button', { name: 'Analizar gastos de cafe-gastos.csv' }).click();
    await page.waitForURL(/\/analisis\/[0-9a-f-]{36}$/);
    await page.getByRole('button', { name: 'Limpiar y analizar' }).click({ timeout: 30_000 });
    await expect(page.getByText('terminado')).toBeVisible({ timeout: 30_000 });

    // 5. Seguridad y registro explican en vez de ofrecer lo que la API niega.
    await page.goto('/cuenta/seguridad');
    await expect(page.getByText('Las sesiones de invitado no usan contraseña')).toBeVisible();
    await page.goto('/registro');
    await expect(page.getByRole('heading', { name: 'Registro cerrado en este demo' })).toBeVisible();

    // 6. Salir: la cuenta vence en ese momento; la sesión ya no sirve.
    await page.goto('/cuenta');
    await page.getByRole('button', { name: 'Cerrar sesión' }).click();
    await page.waitForURL(`${BASE}/`);
    expect((await page.request.get('/api/auth/me')).status()).toBe(401);
  });
});
