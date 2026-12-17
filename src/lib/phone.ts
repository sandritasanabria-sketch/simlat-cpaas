/**
 * Normalización de números móviles de Colombia al formato internacional sin "+":
 * 57 + 10 dígitos que empiezan por 3 (ej. 573001234567).
 */
export class InvalidPhoneError extends Error {
  constructor(public readonly input: string) {
    super(`Número inválido para Colombia: ${input}`);
  }
}

export function normalizeColombianMobile(input: string): string {
  const digits = input.replace(/[\s\-().]/g, '').replace(/^\+/, '').replace(/^00/, '');
  if (!/^\d+$/.test(digits)) throw new InvalidPhoneError(input);

  let national: string;
  if (digits.length === 10) national = digits;
  else if (digits.length === 12 && digits.startsWith('57')) national = digits.slice(2);
  else throw new InvalidPhoneError(input);

  if (!/^3\d{9}$/.test(national)) throw new InvalidPhoneError(input);
  return `57${national}`;
}

export function tryNormalizeColombianMobile(input: string): string | null {
  try {
    return normalizeColombianMobile(input);
  } catch {
    return null;
  }
}
