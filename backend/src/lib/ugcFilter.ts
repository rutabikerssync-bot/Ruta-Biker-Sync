/**
 * Filtro preventivo de contenido objetable para UGC (Google Play UGC & LOPNNA).
 * Normaliza acentos y leetspeak básico antes de evaluar términos prohibidos.
 */

const RAW_BLOCKED_TERMS: ReadonlyArray<string> = [
  'puta', 'puto', 'marico', 'marica', 'cabron', 'pendejo', 'verga', 'coño', 'cono',
  'hijueputa', 'gonorrea', 'malparido', 'imbecil', 'estupido', 'idiota',
  'nazi', 'hitler', 'porn', 'porno', 'xxx', 'sexo', 'violacion', 'violar',
  'matar', 'te voy a matar', 'asesinar', 'secuestrar', 'suicidio',
  'fuck', 'bitch', 'shit', 'asshole', 'nigger', 'faggot', 'rape', 'kill you'
];

function normalizeForFilter(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[@4]/g, 'a')
    .replace(/[3]/g, 'e')
    .replace(/[1!|]/g, 'i')
    .replace(/[0]/g, 'o')
    .replace(/[$5]/g, 's')
    .replace(/\s+/g, ' ')
    .trim();
}

const NORMALIZED_BLOCKED_TERMS: ReadonlyArray<string> = Array.from(
  new Set(RAW_BLOCKED_TERMS.map((term) => normalizeForFilter(term)).filter(Boolean))
);

const BLOCKED_TERM_PATTERNS: ReadonlyArray<RegExp> = NORMALIZED_BLOCKED_TERMS.map((term) => {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i');
});

export function containsObjectionableContent(text: string | null | undefined): boolean {
  if (!text) return false;
  const normalized = normalizeForFilter(text);
  if (!normalized) return false;
  return BLOCKED_TERM_PATTERNS.some((pattern) => pattern.test(normalized));
}
