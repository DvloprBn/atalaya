import { isIPv4, isIPv6 } from 'node:net';

/**
 * v1.1 · La llave con la que se cuentan los topes POR IP (el limitador de NestJS usa `req.ip` tal cual).
 *
 * Con IPv4, una dirección = una llave. Con IPv6 eso no sirve: a un solo cliente (un VPS, una casa) le asignan una
 * red /64 entera, 2^64 direcciones, y podría estrenar una por petición. Por eso una IPv6 se cuenta por su /64.
 * Una IPv4 escrita como IPv6 (`::ffff:1.2.3.4`, lo que da Node con un socket doble) se cuenta como la IPv4.
 */
export function trackerKey(ip: string | undefined): string {
  if (!ip) return 'sin-ip';
  const bare = ip.split('%')[0]; // quita la zona (`fe80::1%eth0`)
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(bare);
  if (mapped && isIPv4(mapped[1])) return mapped[1];
  if (isIPv4(bare)) return bare;
  if (!isIPv6(bare)) return bare; // no debería pasar (Express ya la validó); se cuenta tal cual
  return `${expand(bare).slice(0, 4).join(':')}::/64`;
}

/** Los 8 grupos de una IPv6, en minúsculas y sin ceros a la izquierda (`2001:DB8::1` → 2001,db8,0,0,0,0,0,1). */
function expand(ip: string): string[] {
  const [head, tail = ''] = ip.includes('::') ? ip.split('::') : [ip, undefined];
  const left = head ? head.split(':') : [];
  const right = ip.includes('::') && tail ? tail.split(':') : [];
  // Una IPv4 al final (`64:ff9b::1.2.3.4`) ocupa dos grupos.
  const last = (right.length ? right : left).at(-1) ?? '';
  if (isIPv4(last)) {
    const [a, b, c, d] = last.split('.').map(Number);
    const pair = [((a << 8) | b).toString(16), ((c << 8) | d).toString(16)];
    (right.length ? right : left).splice(-1, 1, ...pair);
  }
  const zeros = Array<string>(8 - left.length - right.length).fill('0');
  return [...left, ...(ip.includes('::') ? zeros : []), ...right].map((g) => parseInt(g, 16).toString(16));
}
