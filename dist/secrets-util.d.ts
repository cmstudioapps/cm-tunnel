/**
 * Remove segredos (tokens) de uma string de log/erro, para nunca ecoar
 * credenciais em saídas de processo ou mensagens de exceção.
 */
export declare function sanitizeOutput(text: string, secret?: string): string;
export declare function escapeRegex(str: string): string;
