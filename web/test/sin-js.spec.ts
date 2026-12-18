// Si alguien envía un formulario antes de que cargue JavaScript (conexión lenta), el navegador lo manda «a mano».
// Sin method="post" lo haría por GET y la contraseña quedaría en la URL: historial y registros del proxy.
// Lo destapó ZAP en v1.0.
import { expect, test } from '@playwright/test';

test.use({ javaScriptEnabled: false });

for (const [path, button] of [['/login', 'Entrar'], ['/registro', /Crear|Registr|Enviar/]] as const) {
  test(`${path}: sin JavaScript, la contraseña no viaja en la URL`, async ({ page }) => {
    await page.goto(path);
    await page.getByLabel('Correo').fill('sin-js@example.com');
    await page.getByLabel(/Contraseña/).first().fill('NoDebeVerse123456');
    const [request] = await Promise.all([
      page.waitForRequest((r) => r.isNavigationRequest()),
      page.getByRole('button', { name: button }).click(),
    ]);
    expect(request.method()).toBe('POST');
    expect(request.url()).not.toContain('NoDebeVerse');
  });
}
