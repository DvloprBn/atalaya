'use client';
import { useCallback, useEffect, useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { api, type TwoFactorStatus } from '@/lib/browser-api';
import { EnableFlow } from './enable-flow';
import { ManagePanel } from './manage-panel';
import { SessionProblem, useMe } from '@/lib/use-me';
import { useLatestRead } from '@/lib/use-latest-read';

// Seguridad de la cuenta. La protección REAL es la API (todas estas rutas piden sesión y
// vuelven a pedir la contraseña); aquí solo se muestra lo que ella responde.
export default function SecurityPage() {
  const { user, failed, retry } = useMe();
  const [status, setStatus] = useState<TwoFactorStatus | null>(null);

  // P-3 · La lectura inicial y la de después de activar/desactivar pueden cruzarse: solo vale la última pedida.
  const begin = useLatestRead();
  const load = useCallback(async () => {
    const isLatest = begin();
    const res = await api.get<TwoFactorStatus>('/api/auth/2fa');
    if (isLatest() && res.ok && res.data) setStatus(res.data);
  }, [begin]);

  useEffect(() => {
    if (user && !user.isGuest) void load();
  }, [user, load]);

  if (failed) return <SessionProblem onRetry={retry} />;
  // v1.1 · Un invitado no tiene contraseña ni puede activar el 2FA (la API responde 403): se explica en vez de ofrecerlo.
  if (user?.isGuest) {
    return (
      <AppShell user={user}>
        <h1>Seguridad</h1>
        <section className="card stack">
          <p>Las sesiones de invitado no usan contraseña ni verificación en dos pasos: viven unas horas y se borran solas.</p>
          <p className="muted">Con una cuenta propia, aquí activarías el 2FA con una app de autenticación.</p>
        </section>
      </AppShell>
    );
  }
  if (!user || !status) return <main className="mono muted" style={{ padding: 40 }}>Cargando…</main>;

  return (
    <AppShell user={user}>
      <h1>Seguridad</h1>
      {status.enabled ? <ManagePanel status={status} onChanged={load} /> : <EnableFlow onDone={load} />}
    </AppShell>
  );
}
