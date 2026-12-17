type Entry = {
  addedAt?: string;
  album?: string;
  artist?: string;
  bitrate?: number;
  codec?: string;
  country?: string;
  discNumber?: number;
  duration?: number;
  genre?: string;
  isFavourite?: boolean;
  kind?: string;
  lastPlayed?: string;
  releaseDate?: string;
  sortOrder?: number;
  sortTitle?: string;
  title?: string;
  totalItems?: number;
  totalTracks?: number;
  trackNumber?: number;
  userRating?: number;
};

type SortDirection = 'asc' | 'desc';

const ARTICLE_AWARE_FIELDS = new Set(['album', 'artist', 'title', 'genre']);
const STRING_FIELDS = new Set(['album', 'artist', 'title', 'genre', 'codec', 'country', 'kind']);
const NUMBER_FIELDS = new Set([
  'bitrate',
  'discNumber',
  'duration',
  'sortOrder',
  'totalItems',
  'totalTracks',
  'trackNumber',
  'userRating',
]);
const DATE_FIELDS = new Set(['addedAt', 'lastPlayed', 'releaseDate']);

const VALID_KEYS = new Set([...STRING_FIELDS, ...NUMBER_FIELDS, ...DATE_FIELDS, 'isFavourite']);

// Reuse a single Intl.Collator instead of recreating options on every comparison
const numericCollator = new Intl.Collator(undefined, { numeric: true });

// For some primary sort keys, enforce a specific secondary sort key and direction.
const FORCED_SORT_KEYS: Record<string, { key: string; direction: SortDirection }> = {
  isFavourite: { key: 'title', direction: 'asc' },
  kind: { key: 'sortOrder', direction: 'asc' },
  userRating: { key: 'title', direction: 'asc' },
};

const removeLeadingArticleUpper = (upper: string): string => {
  if (upper.startsWith('THE ')) return upper.slice(4).trim();
  if (upper.startsWith('AN ')) return upper.slice(3).trim();
  if (upper.startsWith('A ')) return upper.slice(2).trim();
  return upper;
};

interface PrecomputedStringKey {
  /** Uppercased string with leading article removed (if applicable). */
  norm: string;
  /** True when a leading article was stripped from the original string. */
  hadArticle: boolean;
  /** True when the first character of `norm` is a numeric digit or space-coercible number (matches !isNaN(Number(ch))). */
  startsNum: boolean;
  /** Leading integer prefix (when startsNum && sortNumbersFirst), or -1. */
  leadingInt: number;
}

const buildStringKey = (raw: string, ignoreArticles: boolean, extractLeadingInt: boolean): PrecomputedStringKey => {
  const upper = raw.toUpperCase();
  const norm = ignoreArticles ? removeLeadingArticleUpper(upper) : upper;
  const hadArticle = ignoreArticles && norm !== upper;
  const ch = norm.length > 0 ? norm.charCodeAt(0) : -1;
  // Matches `norm.length > 0 && !isNaN(Number(norm[0]))`: digits '0'-'9' or whitespace
  const startsNum = (ch >= 48 && ch <= 57) || ch === 32 || ch === 9 || ch === 10 || ch === 13;
  let leadingInt = -1;
  if (extractLeadingInt && startsNum && ch >= 48 && ch <= 57) {
    let n = ch - 48;
    for (let i = 1; i < norm.length; i++) {
      const c = norm.charCodeAt(i);
      if (c < 48 || c > 57) break;
      n = n * 10 + (c - 48);
    }
    leadingInt = n;
  }
  return { norm, hadArticle, startsNum, leadingInt };
};

const compareStringKeys = (
  a: PrecomputedStringKey,
  b: PrecomputedStringKey,
  isArticleAware: boolean,
  sortNumbersFirst: boolean
): number => {
  if (sortNumbersFirst) {
    if (a.startsNum && !b.startsNum) return -1;
    if (!a.startsNum && b.startsNum) return 1;
    if (a.startsNum && b.startsNum && a.leadingInt !== -1 && b.leadingInt !== -1 && a.leadingInt !== b.leadingInt) {
      return a.leadingInt - b.leadingInt;
    }
    if (isArticleAware && a.norm === b.norm) {
      if (a.hadArticle && !b.hadArticle) return 1;
      if (!a.hadArticle && b.hadArticle) return -1;
    }
    // Note: original number-first branch falls through to compareStringsWithArticles(..., sortNumbersFirst=false)
    // for article-aware fields where both are non-number (or same leading number) — already identical here.
    return numericCollator.compare(a.norm, b.norm);
  }

  if (isArticleAware && a.norm === b.norm) {
    if (a.hadArticle && !b.hadArticle) return 1;
    if (!a.hadArticle && b.hadArticle) return -1;
  }

  if (a.startsNum && !b.startsNum) return 1;
  if (!a.startsNum && b.startsNum) return -1;

  return numericCollator.compare(a.norm, b.norm);
};

type KeyExtractor = (entry: Entry) => any;
type KeyComparator = (a: any, b: any) => number;

interface LevelSpec {
  dir: number;
  extract: KeyExtractor;
  compare: KeyComparator;
}

const makeLevelSpec = (
  key: string,
  dir: number,
  sortNumbersFirst: boolean,
  ignoreLeadingArticles: boolean,
  useSortTitle: boolean
): LevelSpec => {
  if (key === 'title') {
    if (useSortTitle) {
      return {
        dir,
        extract: (e) => {
          const primary = e.sortTitle
            ? buildStringKey(e.sortTitle, false, sortNumbersFirst)
            : buildStringKey(e.title ?? '', ignoreLeadingArticles, sortNumbersFirst);
          const display = e.sortTitle
            ? buildStringKey(e.title ?? '', ignoreLeadingArticles, sortNumbersFirst)
            : primary;
          return [primary, display];
        },
        compare: (a, b) =>
          compareStringKeys(a[0], b[0], true, sortNumbersFirst) ||
          compareStringKeys(a[1], b[1], true, sortNumbersFirst),
      };
    }
    return {
      dir,
      extract: (e) => buildStringKey(e.title ?? '', ignoreLeadingArticles, sortNumbersFirst),
      compare: (a, b) => compareStringKeys(a, b, true, sortNumbersFirst),
    };
  }

  if (STRING_FIELDS.has(key)) {
    const isArticleAware = ARTICLE_AWARE_FIELDS.has(key);
    const ignore = isArticleAware && ignoreLeadingArticles;
    return {
      dir,
      extract: (e) => buildStringKey((e[key as keyof Entry] as string) ?? '', ignore, sortNumbersFirst),
      compare: (a, b) => compareStringKeys(a, b, isArticleAware, sortNumbersFirst),
    };
  }

  if (key === 'isFavourite') {
    return {
      dir,
      extract: (e) => (e.isFavourite ? 1 : 0),
      compare: (a, b) => b - a,
    };
  }

  if (NUMBER_FIELDS.has(key)) {
    return {
      dir,
      extract: (e) => (e[key as keyof Entry] as number) ?? 0,
      compare: (a, b) => a - b,
    };
  }

  if (DATE_FIELDS.has(key)) {
    return {
      dir,
      extract: (e) => {
        const val = e[key as keyof Entry];
        return val == null ? 0 : new Date(val as string).getTime();
      },
      compare: (a, b) => a - b,
    };
  }

  // Fallback to title
  return makeLevelSpec('title', dir, sortNumbersFirst, ignoreLeadingArticles, useSortTitle);
};

/**
 * Sorts an array of entries with configurable multi-level sorting and advanced string handling.
 * Uses Schwartzian transform (precomputing keys in O(N)) and a shared Intl.Collator for speed.
 */
const sortList = ({
  entries,
  options,
  direction = 'asc',
  sortNumbersFirst = false,
  ignoreLeadingArticles = true,
  useSortTitle = false,
}: {
  entries: Entry[];
  options: string;
  direction?: SortDirection;
  sortNumbersFirst?: boolean;
  ignoreLeadingArticles?: boolean;
  useSortTitle?: boolean;
}): Entry[] => {
  const len = entries.length;
  if (len <= 1) return [...entries];

  const optionsArray = options.split('-');

  const primarySortKey = optionsArray[0];
  let primaryDirection: SortDirection = (optionsArray[1] as SortDirection) || 'asc';

  const forced = FORCED_SORT_KEYS[primarySortKey];
  const secondarySortKey = optionsArray[2] || forced?.key || 'title';
  let secondaryDirection: SortDirection = (optionsArray[3] as SortDirection) || 'asc';

  const tertiarySortKey = optionsArray[4] || forced?.key || 'title';
  let tertiaryDirection: SortDirection = (optionsArray[5] as SortDirection) || 'asc';

  const quaternarySortKey = optionsArray[6] || forced?.key || 'title';
  let quaternaryDirection: SortDirection = (optionsArray[7] as SortDirection) || 'asc';

  if (direction === 'desc') {
    primaryDirection = primaryDirection === 'asc' ? 'desc' : 'asc';
    secondaryDirection = forced?.direction ?? (secondaryDirection === 'asc' ? 'desc' : 'asc');
    tertiaryDirection = forced?.direction ?? (tertiaryDirection === 'asc' ? 'desc' : 'asc');
    quaternaryDirection = forced?.direction ?? (quaternaryDirection === 'asc' ? 'desc' : 'asc');
  }

  const rawLevels: Array<[string, number]> = [
    [VALID_KEYS.has(primarySortKey) ? primarySortKey : 'title', primaryDirection === 'asc' ? 1 : -1],
    [VALID_KEYS.has(secondarySortKey) ? secondarySortKey : 'title', secondaryDirection === 'asc' ? 1 : -1],
    [VALID_KEYS.has(tertiarySortKey) ? tertiarySortKey : 'title', tertiaryDirection === 'asc' ? 1 : -1],
    [VALID_KEYS.has(quaternarySortKey) ? quaternarySortKey : 'title', quaternaryDirection === 'asc' ? 1 : -1],
  ];

  // Deduplicate repeated trailing keys (e.g. primary=title, secondary=title, tertiary=title -> 1 level!)
  const levels: LevelSpec[] = [];
  const seenKeys = new Set<string>();
  for (const [k, dir] of rawLevels) {
    if (seenKeys.has(k)) continue;
    seenKeys.add(k);
    levels.push(makeLevelSpec(k, dir, sortNumbersFirst, ignoreLeadingArticles, useSortTitle));
  }

  // Schwartzian transform: precompute keys once per entry (O(N))
  const nLevels = levels.length;
  const decorated = new Array<{ entry: Entry; k0: any; k1: any; k2: any; k3: any }>(len);
  const l0 = levels[0];
  const l1 = levels[1];
  const l2 = levels[2];
  const l3 = levels[3];

  for (let i = 0; i < len; i++) {
    const entry = entries[i];
    decorated[i] = {
      entry,
      k0: l0.extract(entry),
      k1: nLevels > 1 ? l1.extract(entry) : undefined,
      k2: nLevels > 2 ? l2.extract(entry) : undefined,
      k3: nLevels > 3 ? l3.extract(entry) : undefined,
    };
  }

  decorated.sort((a, b) => {
    let c = l0.dir * l0.compare(a.k0, b.k0);
    if (c !== 0 || nLevels === 1) return c;
    c = l1.dir * l1.compare(a.k1, b.k1);
    if (c !== 0 || nLevels === 2) return c;
    c = l2.dir * l2.compare(a.k2, b.k2);
    if (c !== 0 || nLevels === 3) return c;
    return l3.dir * l3.compare(a.k3, b.k3);
  });

  const out = new Array<Entry>(len);
  for (let i = 0; i < len; i++) out[i] = decorated[i].entry;
  return out;
};

const normalizeAlphabetChar = (char: string): string => {
  return char.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase();
};

/**
 * First letter bucket for AlphabetNav. Diacritics are normalized (Ü → U);
 * numbers/symbols map to "#". Uses the same leading-article rules as sort.
 */
export const getAlphabetLetter = (
  title: string | undefined,
  { ignoreLeadingArticles = true }: { ignoreLeadingArticles?: boolean } = {}
): string => {
  const trimmed = (title || '').trim();
  if (!trimmed) return '#';

  const upper = trimmed.toUpperCase();
  const value = ignoreLeadingArticles ? removeLeadingArticleUpper(upper) : upper;

  const firstChar = normalizeAlphabetChar(value[0] || '');
  if (!firstChar) return '#';
  const code = firstChar.charCodeAt(0);
  if (code >= 65 && code <= 90) return firstChar;
  return '#';
};

export const findAlphabetEntryIndex = (
  entries: Entry[],
  letter: string,
  { ignoreLeadingArticles = true }: { ignoreLeadingArticles?: boolean } = {}
): number => {
  return entries.findIndex((entry) => getAlphabetLetter(entry.title, { ignoreLeadingArticles }) === letter);
};

export default sortList;
