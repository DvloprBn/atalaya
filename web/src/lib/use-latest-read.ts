'use client';
import { useCallback, useRef } from 'react';

/**
 * P-3 · «Solo vale la última lectura pedida». Una pantalla que vuelve a leer del servidor (tras una acción, al cambiar
 * de página o en el sondeo) puede tener dos lecturas en vuelo, y la red no promete el orden: si la VIEJA llega al final,
 * pisa a la nueva y la pantalla muestra algo que el servidor ya no dice (pasó en /admin, en el CI de v1.0).
 *
 * Uso:
 *   const begin = useLatestRead();
 *   const load = async () => {
 *     const isLatest = begin();              // cada lectura saca su turno
 *     const res = await api.get(...);
 *     if (isLatest() && res.ok) setData(res.data);  // si salió otro turno después, esta respuesta ya no cuenta
 *   };
 * Un dato que llega por otro camino (la respuesta de guardar, p. ej.) también llama `begin()`: así ninguna lectura
 * pedida ANTES de guardar puede pisar lo guardado.
 */
export function useLatestRead(): () => () => boolean {
  const last = useRef(0);
  return useCallback(() => {
    const turn = ++last.current;
    return () => turn === last.current;
  }, []);
}
