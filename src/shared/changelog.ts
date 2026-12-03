import { compareSemver, parseSemverTuple } from './meta.ts';

export type ChangelogCategory = 'added' | 'changed' | 'fixed' | 'removed' | 'other';

export interface ChangelogSection {
  category: ChangelogCategory;
  title: string;
  items: string[];
}

export interface ChangelogRelease {
  version: string;
  date: string | null;
  sections: ChangelogSection[];
}

export interface ParsedChangelog {
  unreleased: ChangelogSection[];
  releases: ChangelogRelease[];
}

export interface FlattenedChangelogItem {
  version: string;
  category: ChangelogCategory;
  text: string;
}

export const MAX_MANIFEST_CHANGELOG_RELEASES = 10;
export const MAX_CHANGELOG_SECTIONS_PER_RELEASE = 8;
export const MAX_CHANGELOG_ITEMS_PER_SECTION = 20;
export const MAX_CHANGELOG_TEXT_LEN = 240;

const VALID_CATEGORIES: ReadonlySet<ChangelogCategory> = new Set([
  'added',
  'changed',
  'fixed',
  'removed',
  'other',
]);

const CATEGORY_ORDER: readonly ChangelogCategory[] = [
  'added',
  'changed',
  'fixed',
  'removed',
  'other',
];

const CATEGORY_LABELS: Readonly<Record<'zh' | 'en', Record<ChangelogCategory, string>>> = {
  zh: {
    added: '新增',
    changed: '优化',
    fixed: '修复',
    removed: '移除',
    other: '其他',
  },
  en: {
    added: 'Added',
    changed: 'Changed',
    fixed: 'Fixed',
    removed: 'Removed',
    other: 'Other',
  },
};

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const UNRELEASED_HEADING_RE = /^##\s+\[?\s*unreleased\s*\]?\s*$/i;
const RELEASE_HEADING_RE =
  /^##\s+\[?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\]?(?:\s*(?:[-–—]\s*|\()(\d{4}-\d{2}-\d{2})\)?)?\s*$/i;
const SUB_HEADING_RE = /^###\s+(.+?)\s*$/;
const BULLET_LINE_RE = /^\s*[-*]\s+(.+?)\s*$/;

export function cleanVersionString(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^v/i, '');
}

export function getChangelogCategoryLabel(
  category: ChangelogCategory,
  locale: 'zh' | 'en'
): string {
  return CATEGORY_LABELS[locale][category] ?? CATEGORY_LABELS[locale].other;
}

export function classifySectionHeading(title: string): ChangelogCategory {
  const normalized = String(title || '')
    .trim()
    .toLowerCase();
  if (!normalized) return 'other';
  if (
    normalized.includes('新增') ||
    normalized.includes('新功能') ||
    normalized === 'added' ||
    normalized.startsWith('feat') ||
    normalized === 'new'
  ) {
    return 'added';
  }
  if (
    normalized.includes('修复') ||
    normalized.includes('修正') ||
    normalized === 'fixed' ||
    normalized.includes('bug')
  ) {
    return 'fixed';
  }
  if (
    normalized.includes('移除') ||
    normalized.includes('删除') ||
    normalized === 'removed' ||
    normalized.includes('deprecat')
  ) {
    return 'removed';
  }
  if (
    normalized.includes('优化') ||
    normalized.includes('改进') ||
    normalized.includes('变更') ||
    normalized.includes('调整') ||
    normalized === 'changed' ||
    normalized === 'improved' ||
    normalized === 'updated' ||
    normalized.includes('perf')
  ) {
    return 'changed';
  }
  return 'other';
}

function clampText(text: string, maxLen = MAX_CHANGELOG_TEXT_LEN): string {
  const clean = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function stripHtmlComments(markdown: string): string {
  return String(markdown || '').replace(/<!--[\s\S]*?-->/g, '');
}

function finalizeSections(rawSections: ChangelogSection[]): ChangelogSection[] {
  const out: ChangelogSection[] = [];
  for (const sec of rawSections) {
    const items = sec.items
      .map((item) => clampText(item))
      .filter(Boolean)
      .slice(0, MAX_CHANGELOG_ITEMS_PER_SECTION);
    if (items.length === 0) continue;
    const existing = out.find((s) => s.category === sec.category && s.title === sec.title);
    if (existing) {
      for (const item of items) {
        if (existing.items.length >= MAX_CHANGELOG_ITEMS_PER_SECTION) break;
        if (!existing.items.includes(item)) existing.items.push(item);
      }
    } else if (out.length < MAX_CHANGELOG_SECTIONS_PER_RELEASE) {
      out.push({
        category: sec.category,
        title: sec.title,
        items,
      });
    }
  }
  return out;
}

/**
 * Parses a Keep-a-Changelog style CHANGELOG.md into structured unreleased and released entries.
 */
export function parseChangelogMarkdown(markdown: string): ParsedChangelog {
  const lines = stripHtmlComments(markdown).replace(/\r\n/g, '\n').split('\n');

  let unreleased: ChangelogSection[] = [];
  const releases: ChangelogRelease[] = [];
  const seenVersions = new Set<string>();

  type ActiveBucket =
    | { kind: 'unreleased'; sections: ChangelogSection[] }
    | { kind: 'release'; version: string; date: string | null; sections: ChangelogSection[] };

  let active: ActiveBucket | null = null;
  let currentSection: ChangelogSection | null = null;

  const flushActive = () => {
    if (!active) return;
    const sections = finalizeSections(active.sections);
    if (active.kind === 'unreleased') {
      unreleased = sections;
    } else if (!seenVersions.has(active.version)) {
      seenVersions.add(active.version);
      releases.push({
        version: active.version,
        date: active.date,
        sections,
      });
    }
    active = null;
    currentSection = null;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (UNRELEASED_HEADING_RE.test(trimmed)) {
      flushActive();
      active = { kind: 'unreleased', sections: [] };
      continue;
    }

    const relMatch = trimmed.match(RELEASE_HEADING_RE);
    if (relMatch) {
      flushActive();
      const version = cleanVersionString(relMatch[1]);
      const rawDate = relMatch[2]?.trim() || null;
      const date = rawDate && DATE_PATTERN.test(rawDate) ? rawDate : null;
      active = { kind: 'release', version, date, sections: [] };
      continue;
    }

    if (trimmed.startsWith('## ')) {
      flushActive();
      continue;
    }

    if (!active) continue;

    const subMatch = trimmed.match(SUB_HEADING_RE);
    if (subMatch) {
      const title = clampText(subMatch[1], 48);
      const category = classifySectionHeading(title);
      currentSection = { category, title, items: [] };
      active.sections.push(currentSection);
      continue;
    }

    const bulletMatch = line.match(BULLET_LINE_RE);
    if (bulletMatch) {
      const itemText = clampText(bulletMatch[1]);
      if (!itemText) continue;
      if (!currentSection) {
        currentSection = {
          category: 'changed',
          title: CATEGORY_LABELS.zh.changed,
          items: [],
        };
        active.sections.push(currentSection);
      }
      currentSection.items.push(itemText);
    }
  }

  flushActive();
  return { unreleased, releases };
}

/**
 * Defensively normalizes untrusted JSON changelog payloads (e.g. from remote manifest.json
 * or persisted update-state.json) without rejecting the outer manifest.
 */
export function normalizeChangelogReleases(
  raw: unknown,
  maxReleases = MAX_MANIFEST_CHANGELOG_RELEASES
): ChangelogRelease[] {
  if (!Array.isArray(raw) || maxReleases <= 0) return [];
  const out: ChangelogRelease[] = [];
  const seen = new Set<string>();

  for (const entry of raw) {
    if (out.length >= maxReleases) break;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const obj = entry as Record<string, unknown>;
    if (typeof obj.version !== 'string') continue;
    const version = cleanVersionString(obj.version);
    if (!version || !parseSemverTuple(version) || seen.has(version)) continue;

    const date =
      typeof obj.date === 'string' && DATE_PATTERN.test(obj.date.trim())
        ? obj.date.trim()
        : null;

    const rawSections = Array.isArray(obj.sections) ? obj.sections : [];
    const sections: ChangelogSection[] = [];
    for (const secRaw of rawSections) {
      if (sections.length >= MAX_CHANGELOG_SECTIONS_PER_RELEASE) break;
      if (!secRaw || typeof secRaw !== 'object' || Array.isArray(secRaw)) continue;
      const secObj = secRaw as Record<string, unknown>;
      const rawCat = typeof secObj.category === 'string' ? secObj.category.trim() : '';
      const category: ChangelogCategory = VALID_CATEGORIES.has(rawCat as ChangelogCategory)
        ? (rawCat as ChangelogCategory)
        : classifySectionHeading(typeof secObj.title === 'string' ? secObj.title : '');
      const title =
        typeof secObj.title === 'string' && secObj.title.trim()
          ? clampText(secObj.title, 48)
          : CATEGORY_LABELS.zh[category];
      const rawItems = Array.isArray(secObj.items) ? secObj.items : [];
      const items: string[] = [];
      for (const item of rawItems) {
        if (items.length >= MAX_CHANGELOG_ITEMS_PER_SECTION) break;
        if (typeof item !== 'string') continue;
        const clean = clampText(item);
        if (clean && !items.includes(clean)) items.push(clean);
      }
      if (items.length > 0) {
        sections.push({ category, title, items });
      }
    }

    if (sections.length === 0) continue;
    seen.add(version);
    out.push({ version, date, sections });
  }

  return out;
}

/**
 * Selects release notes covering an upgrade from currentVersion to latestVersion (newest first).
 * Supports multi-version jumps (e.g. 0.6.0 -> 0.9.0 includes 0.9.0, 0.8.0, 0.7.0).
 */
export function selectPendingChangelog(
  releases: readonly ChangelogRelease[] | null | undefined,
  currentVersion: string | null,
  latestVersion: string | null
): ChangelogRelease[] {
  if (!releases || releases.length === 0) return [];
  const latest = latestVersion ? cleanVersionString(latestVersion) : null;
  const current = currentVersion ? cleanVersionString(currentVersion) : null;

  const sorted = [...releases].sort((a, b) => compareSemver(b.version, a.version));
  if (!latest || !parseSemverTuple(latest)) return [];

  if (!current || !parseSemverTuple(current)) {
    const exact = sorted.filter((r) => compareSemver(r.version, latest) === 0);
    if (exact.length > 0) return exact;
    return sorted.filter((r) => compareSemver(r.version, latest) <= 0).slice(0, 1);
  }

  const cmp = compareSemver(latest, current);
  if (cmp > 0) {
    return sorted.filter(
      (r) => compareSemver(r.version, current) > 0 && compareSemver(r.version, latest) <= 0
    );
  }
  if (cmp === 0) {
    return sorted.filter((r) => compareSemver(r.version, latest) === 0);
  }
  return [];
}

/**
 * Merges two release lists (e.g. pending remote releases + local installed history),
 * deduplicating by version and sorting newest first.
 */
export function mergeChangelogLists(
  primary: readonly ChangelogRelease[] | null | undefined,
  secondary: readonly ChangelogRelease[] | null | undefined,
  maxReleases = MAX_MANIFEST_CHANGELOG_RELEASES
): ChangelogRelease[] {
  const byVersion = new Map<string, ChangelogRelease>();
  for (const list of [primary, secondary]) {
    if (!list) continue;
    for (const rel of list) {
      const key = cleanVersionString(rel.version);
      if (!key || byVersion.has(key)) continue;
      byVersion.set(key, rel);
    }
  }
  return [...byVersion.values()]
    .sort((a, b) => compareSemver(b.version, a.version))
    .slice(0, maxReleases);
}

export function countChangelogItems(
  releases: readonly ChangelogRelease[] | null | undefined
): number {
  if (!releases) return 0;
  let total = 0;
  for (const rel of releases) {
    for (const sec of rel.sections) {
      total += sec.items.length;
    }
  }
  return total;
}

export function flattenChangelogItems(
  releases: readonly ChangelogRelease[] | null | undefined,
  maxItems?: number
): FlattenedChangelogItem[] {
  if (!releases || releases.length === 0) return [];
  const limit = typeof maxItems === 'number' && maxItems > 0 ? maxItems : Number.POSITIVE_INFINITY;
  const out: FlattenedChangelogItem[] = [];
  for (const rel of releases) {
    for (const sec of rel.sections) {
      for (const text of sec.items) {
        if (out.length >= limit) return out;
        out.push({ version: rel.version, category: sec.category, text });
      }
    }
  }
  return out;
}

/**
 * Renders structured sections back into standard Markdown subsections (`### <title>\n- ...`).
 */
export function renderSectionsMarkdown(
  sections: readonly ChangelogSection[],
  locale: 'zh' | 'en' = 'zh'
): string {
  const ordered = [...sections]
    .filter((s) => s.items.length > 0)
    .sort((a, b) => CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category));
  const blocks: string[] = [];
  for (const sec of ordered) {
    const title = sec.title.trim() || getChangelogCategoryLabel(sec.category, locale);
    const lines = [`### ${title}`, ...sec.items.map((item) => `- ${item}`)];
    blocks.push(lines.join('\n'));
  }
  return blocks.join('\n\n');
}

const RELEASE_COMMIT_RE = /^chore(?:\([^)]+\))?:\s*release\b/i;
const SKIP_COMMIT_TYPE_RE = /^(?:test|ci|style|build)(?:\([^)]+\))?!?:/i;
const CONVENTIONAL_PREFIX_RE = /^([a-z]+)(?:\(([^)]+)\))?!?:\s*(.+)$/i;

/**
 * Generates clean fallback changelog sections from raw git commit messages when `## [Unreleased]` is empty.
 */
export function buildFallbackSectionsFromCommits(commits: readonly string[]): ChangelogSection[] {
  const buckets = new Map<ChangelogCategory, string[]>();

  for (const commit of commits) {
    const firstLine = String(commit || '')
      .split(/\r?\n/)[0]
      ?.trim();
    if (!firstLine) continue;
    if (RELEASE_COMMIT_RE.test(firstLine) || SKIP_COMMIT_TYPE_RE.test(firstLine)) continue;

    let category: ChangelogCategory = 'changed';
    let summary = firstLine;

    const match = firstLine.match(CONVENTIONAL_PREFIX_RE);
    if (match) {
      const type = match[1].toLowerCase();
      summary = match[3].trim();
      if (type === 'feat') {
        category = 'added';
      } else if (type === 'fix') {
        category = 'fixed';
      } else if (type === 'revert') {
        category = 'removed';
      } else {
        category = 'changed';
      }
    }

    const clean = clampText(summary);
    if (!clean) continue;
    const list = buckets.get(category) ?? [];
    if (!list.includes(clean)) {
      list.push(clean);
      buckets.set(category, list);
    }
  }

  const sections: ChangelogSection[] = [];
  for (const category of CATEGORY_ORDER) {
    const items = buckets.get(category);
    if (!items || items.length === 0) continue;
    sections.push({
      category,
      title: CATEGORY_LABELS.zh[category],
      items: items.slice(0, MAX_CHANGELOG_ITEMS_PER_SECTION),
    });
  }
  return sections;
}

/**
 * Extracts the raw Markdown body under `## [version]` (without the version heading line itself).
 */
export function extractReleaseSectionMarkdown(markdown: string, version: string): string | null {
  const target = cleanVersionString(version);
  if (!target) return null;

  const lines = String(markdown || '')
    .replace(/\r\n/g, '\n')
    .split('\n');
  let startIdx = -1;
  let endIdx = lines.length;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (startIdx === -1) {
      const match = trimmed.match(RELEASE_HEADING_RE);
      if (match && cleanVersionString(match[1]) === target) {
        startIdx = i + 1;
      }
    } else if (trimmed.startsWith('## ')) {
      endIdx = i;
      break;
    }
  }

  if (startIdx === -1) return null;
  const body = stripHtmlComments(lines.slice(startIdx, endIdx).join('\n')).trim();
  return body || null;
}

/**
 * Builds the GitHub Release body Markdown for `version` from CHANGELOG.md,
 * appending a compare link to the previous version when available.
 */
export function formatReleaseNotesBody(
  markdown: string,
  version: string,
  options?: {
    repoUrl?: string;
    previousVersion?: string | null;
  }
): string {
  const target = cleanVersionString(version);
  const sectionBody = extractReleaseSectionMarkdown(markdown, target);

  let prev = options?.previousVersion ? cleanVersionString(options.previousVersion) : null;
  if (!prev) {
    const parsed = parseChangelogMarkdown(markdown);
    const idx = parsed.releases.findIndex((r) => cleanVersionString(r.version) === target);
    if (idx >= 0 && idx + 1 < parsed.releases.length) {
      prev = cleanVersionString(parsed.releases[idx + 1].version);
    } else if (idx === -1 && parsed.releases.length > 0) {
      const older = parsed.releases.find((r) => compareSemver(r.version, target) < 0);
      prev = older ? cleanVersionString(older.version) : null;
    }
  }

  const compareLine =
    options?.repoUrl && prev
      ? `**Full Changelog**: ${options.repoUrl.replace(/\/+$/, '')}/compare/v${prev}...v${target}`
      : '';

  if (sectionBody && compareLine) {
    return `${sectionBody}\n\n${compareLine}\n`;
  }
  if (sectionBody) {
    return `${sectionBody}\n`;
  }
  if (compareLine) {
    return `${compareLine}\n`;
  }
  return `Release v${target}\n`;
}

export interface PromoteUnreleasedOptions {
  version: string;
  date: string;
  fallbackSections?: readonly ChangelogSection[];
}

export interface PromoteUnreleasedResult {
  content: string;
  usedFallback: boolean;
  alreadyExists: boolean;
  itemCount: number;
}

const DEFAULT_CHANGELOG_HEADER = [
  '# 更新日志',
  '',
  '本文件记录面向用户的核心变更，发版前将改动整理到 `Unreleased` 下即可自动归档并同步到 GitHub Releases 与应用内更新页。',
  '',
].join('\n');

function countSectionItems(sections: readonly ChangelogSection[]): number {
  return sections.reduce((sum, s) => sum + s.items.length, 0);
}

/**
 * Promotes `## [Unreleased]` into `## [<version>] - <date>` while keeping a fresh `## [Unreleased]`
 * header at the top. Falls back to commit-derived sections if `Unreleased` is empty.
 */
export function promoteUnreleasedInMarkdown(
  markdown: string,
  options: PromoteUnreleasedOptions
): PromoteUnreleasedResult {
  const target = cleanVersionString(options.version);
  const date = DATE_PATTERN.test(options.date) ? options.date : new Date().toISOString().slice(0, 10);
  const normalized = String(markdown || '').replace(/\r\n/g, '\n');
  const parsed = parseChangelogMarkdown(normalized);

  if (parsed.releases.some((r) => cleanVersionString(r.version) === target)) {
    return {
      content: normalized,
      usedFallback: false,
      alreadyExists: true,
      itemCount: countSectionItems(
        parsed.releases.find((r) => cleanVersionString(r.version) === target)?.sections ?? []
      ),
    };
  }

  const hasUnreleasedItems = countSectionItems(parsed.unreleased) > 0;
  const fallback = options.fallbackSections ? [...options.fallbackSections] : [];
  const chosenSections = hasUnreleasedItems ? parsed.unreleased : fallback;
  const usedFallback = !hasUnreleasedItems && countSectionItems(fallback) > 0;
  const itemCount = countSectionItems(chosenSections);

  const renderedBody = renderSectionsMarkdown(chosenSections);
  const releaseBlock = renderedBody
    ? `## [${target}] - ${date}\n\n${renderedBody}`
    : `## [${target}] - ${date}`;

  const lines = normalized.split('\n');
  let unreleasedStart = -1;
  let unreleasedEnd = lines.length;
  let firstH2 = -1;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (firstH2 === -1 && trimmed.startsWith('## ')) {
      firstH2 = i;
    }
    if (unreleasedStart === -1) {
      if (UNRELEASED_HEADING_RE.test(trimmed)) {
        unreleasedStart = i;
      }
    } else if (trimmed.startsWith('## ')) {
      unreleasedEnd = i;
      break;
    }
  }

  if (unreleasedStart !== -1) {
    const before = lines.slice(0, unreleasedStart).join('\n').trimEnd();
    const after = lines.slice(unreleasedEnd).join('\n').trimStart();
    const parts = [
      before || DEFAULT_CHANGELOG_HEADER.trimEnd(),
      '## [Unreleased]',
      releaseBlock,
      ...(after ? [after] : []),
    ];
    return {
      content: `${parts.join('\n\n')}\n`,
      usedFallback,
      alreadyExists: false,
      itemCount,
    };
  }

  if (firstH2 !== -1) {
    const before = lines.slice(0, firstH2).join('\n').trimEnd();
    const after = lines.slice(firstH2).join('\n').trimStart();
    const parts = [
      before || DEFAULT_CHANGELOG_HEADER.trimEnd(),
      '## [Unreleased]',
      releaseBlock,
      after,
    ];
    return {
      content: `${parts.join('\n\n')}\n`,
      usedFallback,
      alreadyExists: false,
      itemCount,
    };
  }

  const header = normalized.trim() ? normalized.trimEnd() : DEFAULT_CHANGELOG_HEADER.trimEnd();
  return {
    content: `${header}\n\n## [Unreleased]\n\n${releaseBlock}\n`,
    usedFallback,
    alreadyExists: false,
    itemCount,
  };
}

/**
 * Merges draft sections into `## [Unreleased]` in CHANGELOG.md without duplicating existing items.
 */
export function upsertUnreleasedDraftInMarkdown(
  markdown: string,
  draftSections: readonly ChangelogSection[]
): { content: string; addedCount: number } {
  const normalized = String(markdown || '').replace(/\r\n/g, '\n');
  const parsed = parseChangelogMarkdown(normalized);

  const merged: ChangelogSection[] = parsed.unreleased.map((s) => ({
    category: s.category,
    title: s.title,
    items: [...s.items],
  }));

  let addedCount = 0;
  for (const draft of draftSections) {
    let target = merged.find((s) => s.category === draft.category);
    if (!target) {
      target = {
        category: draft.category,
        title: draft.title || CATEGORY_LABELS.zh[draft.category],
        items: [],
      };
      merged.push(target);
    }
    for (const item of draft.items) {
      if (!target.items.includes(item)) {
        target.items.push(item);
        addedCount += 1;
      }
    }
  }

  if (addedCount === 0 && normalized.trim().length > 0) {
    return { content: normalized, addedCount: 0 };
  }

  const renderedBody = renderSectionsMarkdown(merged);
  const unreleasedBlock = renderedBody ? `## [Unreleased]\n\n${renderedBody}` : '## [Unreleased]';

  const lines = normalized.split('\n');
  let unreleasedStart = -1;
  let unreleasedEnd = lines.length;
  let firstH2 = -1;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (firstH2 === -1 && trimmed.startsWith('## ')) {
      firstH2 = i;
    }
    if (unreleasedStart === -1) {
      if (UNRELEASED_HEADING_RE.test(trimmed)) {
        unreleasedStart = i;
      }
    } else if (trimmed.startsWith('## ')) {
      unreleasedEnd = i;
      break;
    }
  }

  if (unreleasedStart !== -1) {
    const before = lines.slice(0, unreleasedStart).join('\n').trimEnd();
    const after = lines.slice(unreleasedEnd).join('\n').trimStart();
    const parts = [
      before || DEFAULT_CHANGELOG_HEADER.trimEnd(),
      unreleasedBlock,
      ...(after ? [after] : []),
    ];
    return { content: `${parts.join('\n\n')}\n`, addedCount };
  }

  if (firstH2 !== -1) {
    const before = lines.slice(0, firstH2).join('\n').trimEnd();
    const after = lines.slice(firstH2).join('\n').trimStart();
    const parts = [before || DEFAULT_CHANGELOG_HEADER.trimEnd(), unreleasedBlock, after];
    return { content: `${parts.join('\n\n')}\n`, addedCount };
  }

  const header = normalized.trim() ? normalized.trimEnd() : DEFAULT_CHANGELOG_HEADER.trimEnd();
  return { content: `${header}\n\n${unreleasedBlock}\n`, addedCount };
}
