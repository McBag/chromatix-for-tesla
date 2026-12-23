import { logMediaSessionArtwork } from 'js/debug/debugLog';
import { setMediaSessionPlaybackState } from 'js/services/mediaSessionState';
import { isUserPaused } from 'js/services/pauseLock';

interface MediaArtwork {
  src: string;
  sizes?: string;
  type?: string;
}

interface TrackLike {
  title?: string;
  artist?: string;
  album?: string;
  /** ISO date / year string from Plex (`parentYear`) or Jellyfin (`PremiereDate` / `ProductionYear`). */
  releaseDate?: string | null;
  year?: number | string | null;
  albumYear?: number | string | null;
  parentYear?: number | string | null;
  thumbSm?: string;
  thumbMd?: string;
  /** Pre-built MediaSession artwork (e.g. from ControlBar). Preferred over thumbs. */
  artwork?: MediaArtwork[];
}

/**
 * Tesla media player line 1 (`title`): the plain track title.
 * Unicode (including German umlauts) is kept as-is.
 */
export const formatMediaSessionTitle = (title?: string): string => {
  return (title || '').trim() || 'Chromatix';
};

const yearPattern = /^\s*(\d{4})/;

const toYear = (value: unknown): number | null => {
  if (value == null) return null;
  const match = yearPattern.exec(String(value));
  if (!match) return null;
  const year = Number(match[1]);
  // Plex/Jellyfin use 0 / 0001-01-01 placeholders for "unknown".
  return year >= 1000 && year <= 2999 ? year : null;
};

/**
 * Album release year for the Tesla media bar, or `null` when unknown.
 * Accepts `releaseDate` ("1986-01-01", "1986-11-21T00:00:00Z"), `year`, `albumYear`, `parentYear`.
 */
export const resolveMediaSessionYear = (
  track?: Pick<TrackLike, 'releaseDate' | 'year' | 'albumYear' | 'parentYear'> | null
): number | null => {
  if (!track) return null;
  return toYear(track.albumYear) ?? toYear(track.parentYear) ?? toYear(track.releaseDate) ?? toYear(track.year);
};

/**
 * Tesla media player line 2 (`artist`): "Artist - Album (Year)" when an album is
 * present, otherwise just the artist. The year is only appended when it is known.
 * The MediaMetadata `album` field is still set separately. Unicode is kept as-is.
 */
export const formatMediaSessionArtist = (artist?: string, album?: string, year?: number | null): string => {
  const artistLabel = (artist || '').trim();
  const albumLabel = (album || '').trim();

  if (artistLabel && albumLabel) return `${artistLabel} - ${albumLabel}${year ? ` (${year})` : ''}`;
  return artistLabel;
};

/** MediaMetadata `album` field: "Album (Year)" when the year is known. */
export const formatMediaSessionAlbum = (album?: string, year?: number | null): string => {
  const albumLabel = (album || '').trim();
  if (!albumLabel) return '';
  return year ? `${albumLabel} (${year})` : albumLabel;
};

const buildArtwork = (track: TrackLike): MediaArtwork[] => {
  if (Array.isArray(track.artwork) && track.artwork.length > 0) {
    return track.artwork.filter((item) => Boolean(item?.src));
  }

  const artwork: MediaArtwork[] = [];
  if (track.thumbMd) artwork.push({ src: track.thumbMd, sizes: '512x512', type: 'image/jpeg' });
  else if (track.thumbSm) artwork.push({ src: track.thumbSm, sizes: '256x256', type: 'image/jpeg' });
  return artwork;
};

const artworkSrcs = (items?: ReadonlyArray<{ src?: string }> | null): string[] =>
  (items || []).map((item) => item?.src || '').filter(Boolean);

const sameArtworkSrcs = (
  left?: ReadonlyArray<{ src?: string }> | null,
  right?: ReadonlyArray<{ src?: string }> | null
): boolean => {
  const a = artworkSrcs(left);
  const b = artworkSrcs(right);
  return a.length === b.length && a.every((src, index) => src === b[index]);
};

const cloneArtwork = (items?: ReadonlyArray<MediaArtwork | MediaImage> | null): MediaArtwork[] =>
  (items || [])
    .map((item) => {
      if (!item?.src) return null;
      const cloned: MediaArtwork = { src: item.src };
      if (item.sizes) cloned.sizes = item.sizes;
      if (item.type) cloned.type = item.type;
      return cloned;
    })
    .filter((item): item is MediaArtwork => Boolean(item));

const isSameMetadata = (
  current: MediaMetadata | null | undefined,
  next: { title: string; artist: string; album: string; artwork: MediaArtwork[] }
): boolean => {
  if (!current) return false;
  return (
    current.title === next.title &&
    current.artist === next.artist &&
    current.album === next.album &&
    sameArtworkSrcs(current.artwork, next.artwork)
  );
};

export const teslaSetMetadataFromTrack = (track: TrackLike | null | undefined): void => {
  if (!track || !('mediaSession' in navigator)) return;

  const title = formatMediaSessionTitle(track.title);
  const year = resolveMediaSessionYear(track);
  const artist = formatMediaSessionArtist(track.artist, track.album, year);
  const album = formatMediaSessionAlbum(track.album, year);
  const incomingArtwork = buildArtwork(track);
  const current = navigator.mediaSession.metadata;
  const preservedArtwork = incomingArtwork.length === 0 && artworkSrcs(current?.artwork).length > 0;
  const artwork = preservedArtwork ? cloneArtwork(current?.artwork) : incomingArtwork;
  const next = { title, artist, album, artwork };

  if (isSameMetadata(current, next)) {
    logMediaSessionArtwork('skip', next);
  } else {
    navigator.mediaSession.metadata = new MediaMetadata(next);
    logMediaSessionArtwork(preservedArtwork ? 'preserve' : 'set', next);
  }

  // Explicitly claim 'playing' state early (before loadTrack src swap) so that
  // Tesla's media focus / Bluetooth does not drop during the cold-load gap on auto-next.
  // Never overwrite playbackState back to 'playing' while paused or exit-stopped.
  setMediaSessionPlaybackState(isUserPaused() ? 'paused' : 'playing');
};
