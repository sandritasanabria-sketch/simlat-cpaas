/** Plantillas con variables {{nombre}}. Solo letras, números y guion bajo en el nombre. */
const VAR_RE = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

export const MAX_VARIABLE_LENGTH = 200;

export class TemplateRenderError extends Error {}

export function templateVariables(body: string): string[] {
  const names = new Set<string>();
  for (const m of body.matchAll(VAR_RE)) names.add(m[1]!);
  return [...names];
}

export function renderTemplate(body: string, variables: Record<string, string | number> = {}): string {
  const missing = templateVariables(body).filter((v) => variables[v] === undefined || variables[v] === '');
  if (missing.length) throw new TemplateRenderError(`Faltan variables: ${missing.join(', ')}`);
  return body.replace(VAR_RE, (_, name: string) => {
    const value = String(variables[name]);
    if (value.length > MAX_VARIABLE_LENGTH) {
      throw new TemplateRenderError(`La variable ${name} supera ${MAX_VARIABLE_LENGTH} caracteres`);
    }
    return value;
  });
}
