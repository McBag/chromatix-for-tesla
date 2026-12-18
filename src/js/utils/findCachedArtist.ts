import { sameEntityId } from './findCachedAlbum';

const ARTIST_MAP_KEYS = [
  'allArtistCollectionItems',
  'allArtistGenreItems',
  'allArtistMoodItems',
  'allArtistStyleItems',
  'allArtistTagItems',
] as const;

const ALBUM_MAP_KEYS = [
  'allArtistAlbums',
  'allArtistRelatedAlbums',
  'allArtistAppearanceAlbums',
  'allAlbumCollectionItems',
  'allAlbumGenreItems',
  'allAlbumMoodItems',
  'allAlbumStyleItems',
  'allAlbumTagItems',
] as const;

export interface CachedArtistLike {
  artistId?: unknown;
  title?: string;
  thumbSm?: string | null;
  thumbMd?: string | null;
  genre?: string | null;
  country?: string | null;
  userRating?: number | null;
  isFavourite?: boolean;
  error404?: boolean;
  _isShell?: boolean;
}

type AlbumWithArtist = {
  artistId?: unknown;
  artist?: string | null;
  related?: AlbumWithArtist[] | null;
};

type SearchResultLike = {
  type?: string;
  artistId?: unknown;
  title?: string;
  thumbSm?: string | null;
};

const findArtistInList = (list: CachedArtistLike[] | null | undefined, artistId: unknown): CachedArtistLike | null =>
  Array.isArray(list) ? (list.find((artist) => sameEntityId(artist?.artistId, artistId)) ?? null) : null;

const findArtistNameInAlbums = (list: AlbumWithArtist[] | null | undefined, artistId: unknown): string | null => {
  if (!Array.isArray(list)) return null;
  for (const item of list) {
    if (item && sameEntityId(item.artistId, artistId) && item.artist) {
      return item.artist;
    }
    if (Array.isArray(item?.related)) {
      for (const rel of item.related) {
        if (rel && sameEntityId(rel.artistId, artistId) && rel.artist) {
          return rel.artist;
        }
      }
    }
  }
  return null;
};

/**
 * Resolve an artist from the main list first, then from collection/tag artist caches,
 * search results, or cached album rows (returning a lightweight `_isShell` object so
 * the artist header can render immediately while full details load in the background).
 */
export const findCachedArtist = (
  appModel: Record<string, unknown> | null | undefined,
  variant: string,
  artistId: unknown
): CachedArtistLike | null => {
  if (artistId == null || !appModel) return null;

  // 1. Primary list (`allArtists` or `allAlbumArtists`)
  const primary = findArtistInList(appModel[`all${variant}`] as CachedArtistLike[] | undefined, artistId);
  if (primary) return primary;

  // 2. Fallback to the sibling artist list if present (e.g. Artists vs AlbumArtists)
  const fallbackKey = variant === 'AlbumArtists' ? 'allArtists' : 'allAlbumArtists';
  const sibling = findArtistInList(appModel[fallbackKey] as CachedArtistLike[] | undefined, artistId);
  if (sibling && !sibling.error404) return sibling;

  // 3. Cached artist collection / genre / mood / style / tag item lists (full artist objects)
  for (const key of ARTIST_MAP_KEYS) {
    const map = appModel[key] as Record<string, CachedArtistLike[]> | undefined;
    if (!map || typeof map !== 'object') continue;
    for (const list of Object.values(map)) {
      const found = findArtistInList(list, artistId);
      if (found && !found.error404) return found;
    }
  }

  // 4. Search results (partial shell: title + small thumb)
  const searchResults = appModel.searchResults as SearchResultLike[] | null | undefined;
  if (Array.isArray(searchResults)) {
    const match = searchResults.find((item) => item?.type === 'artist' && sameEntityId(item.artistId, artistId));
    if (match?.title) {
      return {
        artistId: String(artistId),
        title: match.title,
        thumbSm: match.thumbSm ?? null,
        _isShell: true,
      };
    }
  }

  // 5. Albums cache (lightweight instant-shell with artist name when navigating from an album)
  const fromAllAlbums = findArtistNameInAlbums(appModel.allAlbums as AlbumWithArtist[] | undefined, artistId);
  if (fromAllAlbums) {
    return {
      artistId: String(artistId),
      title: fromAllAlbums,
      _isShell: true,
    };
  }

  for (const key of ALBUM_MAP_KEYS) {
    const map = appModel[key] as Record<string, AlbumWithArtist[]> | undefined;
    if (!map || typeof map !== 'object') continue;
    for (const list of Object.values(map)) {
      const name = findArtistNameInAlbums(list, artistId);
      if (name) {
        return {
          artistId: String(artistId),
          title: name,
          _isShell: true,
        };
      }
    }
  }

  return null;
};
