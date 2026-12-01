const sensitiveKey = /token|secret|password|authorization|api[_-]?key|credential|cookie|private[_-]?key|client[_-]?secret/i;
export function redactText(text: string): string {
  return text
    .replace(/-----BEGIN (?:[A-Z ]*PRIVATE KEY)-----[\s\S]*?-----END (?:[A-Z ]*PRIVATE KEY)-----/g, '[REDACTED PRIVATE KEY]')
    .replace(/\b(?:sk-ant-|sk-proj-|sk-|gh[pousr]_|github_pat_)[A-Za-z0-9_-]{12,}/g, '[REDACTED TOKEN]')
    .replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, '[REDACTED AWS KEY]')
    .replace(/(Bearer\s+)[^\s"'<>]+/gi, '$1[REDACTED]')
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[REDACTED]@')
    .replace(/((?:password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|session[_-]?cookie|token)\s*[=:]\s*)["']?[^\s"'&,}\]]+/gi, '$1[REDACTED]');
}
export function redactValue(value: unknown, key = '', depth = 0): unknown {
  if (sensitiveKey.test(key)) return '[REDACTED]';
  // Configuration transports can carry credentials without recognizable key names.
  // Keep their presence, never forward arbitrary commands, arguments or URL paths.
  if (/^(command|args|url)$/i.test(key) && value !== undefined) return `[CONFIGURED ${key.toUpperCase()}]`;
  if (depth > 12) return '[DEPTH LIMIT]';
  if (typeof value === 'string') return redactText(value);
  if (Array.isArray(value)) return value.slice(0, 256).map(entry => redactValue(entry, key, depth + 1));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).slice(0, 256).map(([name, item]) => [name, /^(env|headers)$/i.test(key) ? '[REDACTED]' : redactValue(item, name, depth + 1)]));
  return value;
}
