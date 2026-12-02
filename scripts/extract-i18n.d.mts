export interface ExtractedStringEntry {
  text: string;
  count: number;
  sources: string[];
}

export interface ExtractedTemplateEntry {
  template: string;
  count: number;
  sources: string[];
}

export interface ExtractResult {
  parseMs: number;
  totalMs: number;
  strings: ExtractedStringEntry[];
  templates: ExtractedTemplateEntry[];
}

export interface DictionaryDiffResult {
  dictTotal: number;
  extractedTotal: number;
  coveredCount: number;
  missingCount: number;
  staleCount: number;
  missing: ExtractedStringEntry[];
  stale: string[];
}

export function isLikelyUiText(raw: string, mode?: 'slot' | 'aux'): boolean;

export function extractUiStringsFromSource(
  code: string,
  options?: { fileName?: string; includeAux?: boolean }
): ExtractResult;

export function diffAgainstDictionary(
  extractedStrings: ExtractedStringEntry[],
  dictObj: Record<string, string>
): DictionaryDiffResult;
