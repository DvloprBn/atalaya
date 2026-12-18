'use client';
import { useCallback, useEffect, useState } from 'react';
import { AppShell } from '@/components/app-shell';
import { api, type UploadPage } from '@/lib/browser-api';
import { isPending } from '@/lib/upload-view';
import { Pager } from '../admin/seguridad/pager';
import { Samples } from './samples';
import { UploadForm } from './upload-form';
import { UploadsTable } from './uploads-table';
import { SessionProblem, useMe } from '@/lib/use-me';
import { useLatestRead } from '@/lib/use-latest-read';

// Sondeo con retroceso: 2 s, 3 s, 4.5 s… hasta 8 s. Un sondeo fijo y rápido gastaría el tope de peticiones por IP (60/min por ruta).
const pollDelay = (tries: number) => Math.min(2000 * 1.5 ** tries, 8000);

// Mis archivos. La protección REAL es la API (cada archivo es de su dueño; el ajeno responde 404).
export default function FilesPage() {
  const { user, failed, retry } = useMe();
  const [data, setData] = useState<UploadPage | null>(null);
  const [page, setPage] = useState(1);

  // El sondeo, borrar y cambiar de página lanzan lecturas que pueden cruzarse: solo vale la última pedida (P-3).
  const begin = useLatestRead();
  const load = useCallback(async () => {
    const isLatest = begin();
    const res = await api.get<UploadPage>(`/api/uploads?page=${page}`);
    if (isLatest() && res.ok && res.data) setData(res.data);
  }, [page, begin]);


  useEffect(() => {
    if (user) void load();
  }, [user, load]);

  // Mientras el worker no termine con algún archivo, la lista se vuelve a leer sola; cuando todo se resuelve, para.
  const waiting = data?.items.some(isPending) ?? false;
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!waiting) return setTries(0);
    const timer = setTimeout(() => {
      void load();
      setTries((n) => n + 1);
    }, pollDelay(tries));
    return () => clearTimeout(timer);
  }, [waiting, tries, load]);

  if (failed) return <SessionProblem onRetry={retry} />;
  if (!user) return <main className="mono muted" style={{ padding: 40 }}>Cargando…</main>;

  return (
    <AppShell user={user}>
      <h1>Mis archivos</h1>
      <div className="stack">
        {/* v1.1 · El invitado trabaja con los datos de ejemplo ya cargados; subir no está disponible (la API: 403). */}
        {user.isGuest ? (
          <section className="card stack" data-testid="guest-files">
            <h2>Tus datos de ejemplo</h2>
            <p>
              Tu sesión trae 4 archivos de un café ficticio: ventas con errores sembrados, gastos, facturas CFDI en un .zip y un
              reporte en PDF. El revisor los acaba de leer como a cualquier subida; cuando estén aceptados, empieza un análisis
              en <a href="/analisis">«Mis análisis»</a>.
            </p>
          </section>
        ) : (
          <UploadForm onUploaded={() => (setPage(1), void load())} />
        )}
        <Samples />
        <section className="card stack" aria-labelledby="lista">
          <h2 id="lista">Subidos</h2>
          {data && <UploadsTable items={data.items} onChanged={() => void load()} />}
          {data && data.total > data.pageSize && <Pager page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
        </section>
      </div>
    </AppShell>
  );
}
