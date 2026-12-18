'use client';
import { AuthShell } from '@/components/auth-shell';
import { GoogleButton } from '@/components/google-button';
import { GuestButton } from '@/components/guest-entry';
import { api } from '@/lib/browser-api';
import { useDemo } from '@/lib/use-demo';
import { useForm } from '@/lib/use-form';

export default function RegisterPage() {
  const demo = useDemo();
  const { busy, result, onSubmit } = useForm(({ email, password }) => api.post('/api/auth/register', { email, password }));

  // Tras enviar, la pantalla dice lo mismo exista o no la cuenta: el resultado
  // real le llega al dueño del correo, por correo (sin enumeración).
  if (result?.ok) {
    return (
      <AuthShell>
        <div className="stack">
          <h1>Revisa tu correo</h1>
          <p role="status">{result.message}</p>
          <p className="muted">El enlace vence en 24 horas. En desarrollo, los correos llegan a Mailpit: http://localhost:3071</p>
        </div>
      </AuthShell>
    );
  }

  // v1.1 · Con el modo invitado el registro público está cerrado (la API responde 404): se dice, y se ofrece la entrada.
  if (demo?.guest.enabled) {
    return (
      <AuthShell>
        <div className="stack">
          <h1>Registro cerrado en este demo</h1>
          <p>Para probar Atalaya no necesitas cuenta: entra como invitado y trabaja con los datos de ejemplo.</p>
        </div>
        <GuestButton primary />
        <p style={{ fontSize: 14 }}>
          ¿Ya tienes cuenta? <a href="/login">Inicia sesión</a>
        </p>
      </AuthShell>
    );
  }

  return (
    <AuthShell>
      <div className="stack">
        <h1>Crear una cuenta</h1>
        <p className="muted">Atalaya es un proyecto de estudio: usa solo datos de prueba.</p>
        {demo?.enabled && demo.limits && (
          <p data-testid="demo-notice">
            <strong>Cuenta de prueba:</strong> se borra con todo lo que subas {demo.accountHours} horas después de confirmar tu
            correo. Hasta {demo.limits.files} archivos de {demo.limits.megabytes} MB y {demo.limits.rows.toLocaleString('es-MX')} filas,
            y {demo.limits.analysesPerDay} análisis al día.
          </p>
        )}
      </div>
      <form method="post" onSubmit={onSubmit} className="stack">
        <label>
          Correo
          <input name="email" type="email" required maxLength={254} autoComplete="email" placeholder="tu@correo.com" />
        </label>
        <label>
          Contraseña (mínimo 12 caracteres; una frase sirve)
          <input name="password" type="password" required minLength={12} maxLength={128} autoComplete="new-password" />
        </label>
        <button disabled={busy}>Crear cuenta</button>
        {result && !result.ok && <p role="alert">{result.message}</p>}
      </form>
      <GoogleButton />
      <p style={{ fontSize: 14 }}>
        ¿Ya tienes cuenta? <a href="/login">Inicia sesión</a>
      </p>
    </AuthShell>
  );
}
