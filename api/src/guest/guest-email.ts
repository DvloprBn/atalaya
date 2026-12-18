// v1.1 · El correo de un invitado. No es de nadie: `.invalid` es un dominio reservado que NUNCA entrega (RFC 2606),
// así que ni por error un correo de Atalaya puede llegarle a una persona real. La base exige esta forma exacta
// (CHECK `users_guest_shape`) y reserva el dominio para invitados (`users_guest_domain_reserved`).
import { randomBytes } from 'node:crypto';

export const GUEST_DOMAIN = 'invitado.invalid';

/** `invitado-<32 hex>@invitado.invalid`: 128 bits al azar, imposible de adivinar o de repetir. */
export function newGuestEmail(): string {
  return `invitado-${randomBytes(16).toString('hex')}@${GUEST_DOMAIN}`;
}

/** ¿Es una dirección que no se puede (ni se debe) usar para mandar correo ni para crear una cuenta normal? */
export function isUndeliverable(email: string): boolean {
  return /\.invalid$/i.test(email.trim());
}
