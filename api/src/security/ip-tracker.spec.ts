import { trackerKey } from './ip-tracker.js';

describe('trackerKey: la llave de los topes por IP', () => {
  it('IPv4: cada dirección cuenta aparte', () => {
    expect(trackerKey('203.0.113.7')).toBe('203.0.113.7');
    expect(trackerKey('203.0.113.8')).not.toBe(trackerKey('203.0.113.7'));
  });

  it('IPv4 escrita como IPv6 (socket doble de Node) = la misma IPv4', () => {
    expect(trackerKey('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(trackerKey('::FFFF:203.0.113.7')).toBe('203.0.113.7');
  });

  it('IPv6: toda la /64 comparte el tope (estrenar dirección no da cupo nuevo)', () => {
    const key = trackerKey('2001:db8:1:2::1');
    expect(key).toBe('2001:db8:1:2::/64');
    for (const ip of ['2001:db8:1:2::2', '2001:db8:1:2:ffff:ffff:ffff:ffff', '2001:DB8:0001:0002:0:0:0:9', '2001:db8:1:2::1%eth0']) {
      expect(trackerKey(ip), ip).toBe(key);
    }
  });

  it('IPv6: otra /64 es otra llave', () => {
    expect(trackerKey('2001:db8:1:3::1')).not.toBe(trackerKey('2001:db8:1:2::1'));
  });

  it('formas raras: «::», «::1», IPv4 al final y sin dirección', () => {
    expect(trackerKey('::')).toBe('0:0:0:0::/64');
    expect(trackerKey('::1')).toBe('0:0:0:0::/64');
    expect(trackerKey('64:ff9b::198.51.100.1')).toBe('64:ff9b:0:0::/64');
    expect(trackerKey('fe80::1:2:3:4')).toBe('fe80:0:0:0::/64');
    expect(trackerKey(undefined)).toBe('sin-ip');
  });
});
