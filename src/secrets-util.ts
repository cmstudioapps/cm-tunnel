/**
 * Remove segredos (tokens) de uma string de log/erro, para nunca ecoar
 * credenciais em saídas de processo ou mensagens de exceção.
 */
export function sanitizeOutput(text: string, secret?: string): string {
  let sanitized = text;
  if (secret && secret.length > 8) {
    sanitized = sanitized.replace(new RegExp(escapeRegex(secret), "g"), "[TOKEN OCULTO]");
  }
  // Remove padrões comuns de JWT tokens em logs.
  sanitized = sanitized.replace(/eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[TOKEN OCULTO]");
  return sanitized;
}

export function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
