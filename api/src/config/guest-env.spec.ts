import { GUEST_ACCOUNT_TTL_S, loadGuest } from './guest-env.js';

describe('loadGuest (configuración del modo invitado)', () => {
  it('sin GUEST_MODE no hay invitados', () => {
    expect(loadGuest({})).toBeNull();
    expect(loadGuest({ GUEST_MODE: 'false' })).toBeNull();
  });

  it('con GUEST_MODE=true: 2 h y los topes aprobados (30 vivos, 60 por hora, 6 análisis, 200 al día)', () => {
    expect(loadGuest({ GUEST_MODE: 'true' })).toEqual({
      accountTtlS: GUEST_ACCOUNT_TTL_S, maxLive: 30, newPerHour: 60, analysesPerGuest: 6, analysesPerDay: 200, samplesDir: '/app/muestras',
    });
  });

  it('rechaza un GUEST_MODE que no sea true/false', () => {
    expect(() => loadGuest({ GUEST_MODE: 'yes' })).toThrow('GUEST_MODE');
  });

  it('no arranca con la demo de 24 h encendida a la vez (en público hay un solo modo)', () => {
    expect(() => loadGuest({ GUEST_MODE: 'true', DEMO_MODE: 'true' })).toThrow('juntos');
    expect(loadGuest({ GUEST_MODE: 'true', DEMO_MODE: 'false' })).not.toBeNull();
  });

  it('la vida se puede ACORTAR en desarrollo, nunca alargar', () => {
    expect(loadGuest({ GUEST_MODE: 'true', GUEST_ACCOUNT_TTL_S: '30' })?.accountTtlS).toBe(30);
    expect(() => loadGuest({ GUEST_MODE: 'true', GUEST_ACCOUNT_TTL_S: '9' })).toThrow('GUEST_ACCOUNT_TTL_S');
    expect(() => loadGuest({ GUEST_MODE: 'true', GUEST_ACCOUNT_TTL_S: '7201' })).toThrow('GUEST_ACCOUNT_TTL_S');
  });

  it('el tope de vivos se puede bajar (pruebas), nunca subir', () => {
    expect(loadGuest({ GUEST_MODE: 'true', GUEST_MAX_LIVE: '3' })?.maxLive).toBe(3);
    expect(() => loadGuest({ GUEST_MODE: 'true', GUEST_MAX_LIVE: '31' })).toThrow('GUEST_MAX_LIVE');
    expect(() => loadGuest({ GUEST_MODE: 'true', GUEST_MAX_LIVE: '0' })).toThrow('GUEST_MAX_LIVE');
  });

  it('en producción la vida es exactamente 2 h: es lo que la pantalla le promete al invitado', () => {
    expect(() => loadGuest({ GUEST_MODE: 'true', NODE_ENV: 'production', GUEST_ACCOUNT_TTL_S: '60' })).toThrow('7200');
    expect(loadGuest({ GUEST_MODE: 'true', NODE_ENV: 'production' })?.accountTtlS).toBe(GUEST_ACCOUNT_TTL_S);
  });
});
