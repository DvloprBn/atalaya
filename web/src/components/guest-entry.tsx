'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/browser-api';
import { useDemo } from '@/lib/use-demo';

/**
 * v1.1 · «Entrar como invitado»: un clic, sin registro, sin correo. Solo aparece si la API dice que el modo está
 * encendido (GET /api/demo). La pantalla no decide nada: la cuenta, la vida de 2 h y los topes los pone la API.
 */
export function GuestButton({ primary = false }: { primary?: boolean }) {
  const router = useRouter();
  const demo = useDemo();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!demo?.guest.enabled) return null;

  async function enter() {
    if (busy) return;
    setBusy(true);
    setError('');
    const res = await api.post('/api/auth/guest');
    if (res.ok) return router.push('/archivos');
    setBusy(false);
    // 429 (tope por IP) y 503 (lleno) traen su propio mensaje de la API, sin cifras de nadie.
    setError(res.message ?? 'No se pudo entrar como invitado. Intenta de nuevo en un rato.');
  }

  return (
    <div className="stack" data-testid="guest-entry">
      <button type="button" className={primary ? undefined : 'secondary'} onClick={enter} disabled={busy}>
        {busy ? 'Preparando tus datos de ejemplo…' : 'Entrar como invitado'}
      </button>
      <p className="muted" style={{ fontSize: 14, margin: 0 }}>
        Sin registro ni correo: un café ficticio con ventas, gastos, CFDI y un PDF ya cargados. Todo se borra a las{' '}
        {demo.guest.accountHours} horas.
      </p>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

/** El enlace al registro, que desaparece con el modo invitado (la API lo cierra: 404). Mientras no se sabe, no se pinta. */
export function RegisterLink({ className, children }: { className?: string; children: React.ReactNode }) {
  const demo = useDemo();
  if (!demo || demo.guest.enabled) return null;
  return (
    <a href="/registro" className={className}>
      {children}
    </a>
  );
}
