import { describe, expect, it } from 'vitest';
import { renderTemplate, templateVariables } from '../../src/lib/templates.js';
import { parseReceipt } from '../../src/worker/smpp-client.js';

describe('plantillas', () => {
  it('extrae y reemplaza variables', () => {
    const body = 'Hola {{nombre}}, tu código es {{ codigo }}. {{nombre}}';
    expect(templateVariables(body)).toEqual(['nombre', 'codigo']);
    expect(renderTemplate(body, { nombre: 'Ana', codigo: 1234 })).toBe('Hola Ana, tu código es 1234. Ana');
  });

  it('falla si falta una variable', () => {
    expect(() => renderTemplate('Hola {{nombre}}', {})).toThrow(/nombre/);
  });
});

describe('recibos SMPP', () => {
  it('interpreta el texto estándar del DLR', () => {
    expect(parseReceipt('id:abc123 sub:001 dlvrd:001 submit date:2612161200 done date:2612161201 stat:DELIVRD err:000 text:')).toEqual({
      id: 'abc123',
      stat: 'DELIVRD',
      err: '000',
    });
  });
});
