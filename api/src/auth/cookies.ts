import type { CookieOptions, Response } from 'express';

// Dos cookies, las dos httpOnly (JavaScript del navegador no las puede leer: un XSS no las roba), y las dos con el
// prefijo __Host-: el navegador SOLO la acepta con Secure, Path=/ y sin Domain, así que no la puede pisar ni
// duplicar un subdominio (los casos de estudio viven en subdominios del portafolio, lección 66).
//
// v1.1 · El refresh era __Secure- con Path=/api/auth (para que viajara a menos rutas). Pero __Secure- SÍ admite
// Domain=: otro subdominio podía plantar su propio refresh con una ruta más larga (/api/auth/refresh), el navegador
// lo mandaba PRIMERO y el servidor se quedaba con él: la víctima terminaba en la sesión del atacante (con el modo
// invitado, conseguir un refresh válido ya no cuesta ni registrarse). Viajar a más rutas cuesta poco (sigue siendo
// httpOnly y Strict); que otro sitio elija tu sesión, no.
export const ACCESS_COOKIE = '__Host-atalaya_access';
export const REFRESH_COOKIE = '__Host-atalaya_refresh';
const REFRESH_PATH = '/';

// Secure también en local: los navegadores (y curl) tratan http://localhost como seguro.
// SameSite=Strict: otro sitio no puede hacer que el navegador las mande (CSRF).
const BASE: CookieOptions = { httpOnly: true, secure: true, sameSite: 'strict' };

export interface SessionCookies {
  access: string;
  refresh: string;
  accessMaxAgeMs: number;
  refreshMaxAgeMs: number;
}

export function setSessionCookies(res: Response, tokens: SessionCookies): void {
  res.cookie(ACCESS_COOKIE, tokens.access, { ...BASE, path: '/', maxAge: tokens.accessMaxAgeMs });
  res.cookie(REFRESH_COOKIE, tokens.refresh, { ...BASE, path: REFRESH_PATH, maxAge: tokens.refreshMaxAgeMs });
}

export function clearSessionCookies(res: Response): void {
  res.clearCookie(ACCESS_COOKIE, { ...BASE, path: '/' });
  res.clearCookie(REFRESH_COOKIE, { ...BASE, path: REFRESH_PATH });
}
