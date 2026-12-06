import { clearPauseLock, engagePauseLock } from 'js/services/pauseLock';
import {
  formatMediaSessionAlbum,
  formatMediaSessionArtist,
  formatMediaSessionTitle,
  resolveMediaSessionYear,
  teslaSetMetadataFromTrack,
} from './teslaArtworkFix';

describe('Testing "formatMediaSessionTitle" function', () => {
  test('Returns the plain track title', () => {
    expect(formatMediaSessionTitle('Hungry for Life')).toBe('Hungry for Life');
  });

  test('Trims whitespace', () => {
    expect(formatMediaSessionTitle('  Hungry for Life  ')).toBe('Hungry for Life');
  });

  test('Falls back to Chromatix when the title is missing', () => {
    expect(formatMediaSessionTitle('')).toBe('Chromatix');
    expect(formatMediaSessionTitle(undefined)).toBe('Chromatix');
    expect(formatMediaSessionTitle('   ')).toBe('Chromatix');
  });
});

describe('Testing "formatMediaSessionArtist" function', () => {
  test('Returns Artist - Album when both are present', () => {
    expect(formatMediaSessionArtist('April Art', 'Fairground')).toBe('April Art - Fairground');
  });

  test('Returns just the artist when no album is present', () => {
    expect(formatMediaSessionArtist('April Art', '')).toBe('April Art');
    expect(formatMediaSessionArtist('April Art', undefined)).toBe('April Art');
    expect(formatMediaSessionArtist('April Art', '   ')).toBe('April Art');
  });

  test('Trims whitespace around artist and album', () => {
    expect(formatMediaSessionArtist('  April Art  ', '  Fairground  ')).toBe('April Art - Fairground');
  });

  test('Returns an empty string when the artist is missing', () => {
    expect(formatMediaSessionArtist('', 'Fairground')).toBe('');
    expect(formatMediaSessionArtist(undefined, 'Fairground')).toBe('');
    expect(formatMediaSessionArtist('', '')).toBe('');
  });
});

describe('Album year in the Tesla media bar', () => {
  test('Appends the year in brackets after the album', () => {
    expect(formatMediaSessionArtist('Kreator', 'Pleasure to Kill', 1986)).toBe('Kreator - Pleasure to Kill (1986)');
    expect(formatMediaSessionAlbum('Pleasure to Kill', 1986)).toBe('Pleasure to Kill (1986)');
  });

  test('Shows no brackets when the year is unknown', () => {
    expect(formatMediaSessionArtist('Kreator', 'Pleasure to Kill', null)).toBe('Kreator - Pleasure to Kill');
    expect(formatMediaSessionAlbum('Pleasure to Kill', null)).toBe('Pleasure to Kill');
  });

  test('Never shows a year without an album', () => {
    expect(formatMediaSessionArtist('Kreator', '', 1986)).toBe('Kreator');
    expect(formatMediaSessionAlbum('', 1986)).toBe('');
  });

  test('Reads the year from Plex / Jellyfin release dates and year fields', () => {
    expect(resolveMediaSessionYear({ releaseDate: '1986-01-01' })).toBe(1986);
    expect(resolveMediaSessionYear({ releaseDate: '2019-11-21T00:00:00.0000000Z' })).toBe(2019);
    expect(resolveMediaSessionYear({ year: 2004 })).toBe(2004);
    expect(resolveMediaSessionYear({ parentYear: '2011', releaseDate: '2020-01-01' })).toBe(2011);
  });

  test('Ignores missing and placeholder dates', () => {
    expect(resolveMediaSessionYear({})).toBeNull();
    expect(resolveMediaSessionYear({ releaseDate: null })).toBeNull();
    expect(resolveMediaSessionYear({ releaseDate: '0001-01-01T00:00:00Z' })).toBeNull();
    expect(resolveMediaSessionYear({ year: 0 })).toBeNull();
    expect(resolveMediaSessionYear({ releaseDate: 'unknown' })).toBeNull();
    expect(resolveMediaSessionYear(null)).toBeNull();
  });
});

describe('Testing "teslaSetMetadataFromTrack" function', () => {
  const originalMediaSession = Object.getOwnPropertyDescriptor(navigator, 'mediaSession');
  const originalMediaMetadata = globalThis.MediaMetadata;

  beforeEach(() => {
    class FakeMediaMetadata {
      title: string;
      artist: string;
      album: string;
      artwork: MediaImage[];

      constructor(init: MediaMetadataInit) {
        this.title = init.title ?? '';
        this.artist = init.artist ?? '';
        this.album = init.album ?? '';
        this.artwork = init.artwork ? [...init.artwork] : [];
      }
    }

    globalThis.MediaMetadata = FakeMediaMetadata as typeof MediaMetadata;
    Object.defineProperty(navigator, 'mediaSession', {
      configurable: true,
      value: {
        metadata: null,
        playbackState: 'none',
      },
    });
  });

  afterEach(() => {
    globalThis.MediaMetadata = originalMediaMetadata;
    if (originalMediaSession) {
      Object.defineProperty(navigator, 'mediaSession', originalMediaSession);
    } else {
      // @ts-expect-error cleanup in jsdom
      delete navigator.mediaSession;
    }
  });

  test('Sets title to the track title and artist to Artist - Album', () => {
    teslaSetMetadataFromTrack({
      title: 'Hungry for Life',
      artist: 'April Art',
      album: 'Fairground',
    });

    expect(navigator.mediaSession.metadata?.title).toBe('Hungry for Life');
    expect(navigator.mediaSession.metadata?.artist).toBe('April Art - Fairground');
    expect(navigator.mediaSession.metadata?.album).toBe('Fairground');
    expect(navigator.mediaSession.playbackState).toBe('playing');
  });

  test('Keeps a plain artist line when no album is present', () => {
    teslaSetMetadataFromTrack({
      title: 'Hungry for Life',
      artist: 'April Art',
    });

    expect(navigator.mediaSession.metadata?.title).toBe('Hungry for Life');
    expect(navigator.mediaSession.metadata?.artist).toBe('April Art');
    expect(navigator.mediaSession.metadata?.album).toBe('');
  });

  test('Does not replace MediaMetadata when the same artwork is set again', () => {
    const track = {
      title: 'They Escaped the Weight of Darkness',
      artist: 'Agalloch',
      album: 'Marrow of the Spirit',
      thumbMd: 'https://example/thumb-680.jpg',
      thumbSm: 'https://example/thumb-360.jpg',
    };

    teslaSetMetadataFromTrack(track);
    const first = navigator.mediaSession.metadata;
    teslaSetMetadataFromTrack({
      ...track,
      artwork: [{ src: track.thumbMd, sizes: '512x512', type: 'image/jpeg' }],
    });

    expect(navigator.mediaSession.metadata).toBe(first);
    expect(navigator.mediaSession.metadata?.artwork).toHaveLength(1);
    expect(navigator.mediaSession.metadata?.artwork[0].src).toBe(track.thumbMd);
    expect(navigator.mediaSession.playbackState).toBe('playing');
  });

  test('Keeps existing artwork when a later update has no thumb', () => {
    teslaSetMetadataFromTrack({
      title: 'They Escaped the Weight of Darkness',
      artist: 'Agalloch',
      album: 'Marrow of the Spirit',
      thumbMd: 'https://example/thumb-680.jpg',
    });

    teslaSetMetadataFromTrack({
      title: 'Into the Painted Grey',
      artist: 'Agalloch',
      album: 'Marrow of the Spirit',
    });

    expect(navigator.mediaSession.metadata?.title).toBe('Into the Painted Grey');
    expect(navigator.mediaSession.metadata?.artwork).toHaveLength(1);
    expect(navigator.mediaSession.metadata?.artwork[0].src).toBe('https://example/thumb-680.jpg');
  });

  test('Shows the album year on the second line', () => {
    teslaSetMetadataFromTrack({
      title: 'Riot of Violence',
      artist: 'Kreator',
      album: 'Pleasure to Kill',
      releaseDate: '1986-01-01',
    });

    expect(navigator.mediaSession.metadata?.artist).toBe('Kreator - Pleasure to Kill (1986)');
    expect(navigator.mediaSession.metadata?.album).toBe('Pleasure to Kill (1986)');
  });

  test('Does not re-send identical metadata with a year (artwork double-send guard)', () => {
    const track = {
      title: 'Riot of Violence',
      artist: 'Kreator',
      album: 'Pleasure to Kill',
      releaseDate: '1986-01-01',
      thumbMd: 'https://example/kreator-680.jpg',
    };
    teslaSetMetadataFromTrack(track);
    const first = navigator.mediaSession.metadata;
    // ControlBar sends the same track with prebuilt artwork.
    teslaSetMetadataFromTrack({
      title: track.title,
      artist: track.artist,
      album: track.album,
      releaseDate: track.releaseDate,
      thumbMd: track.thumbMd,
      artwork: [{ src: track.thumbMd, sizes: '512x512', type: 'image/jpeg' }],
    });
    expect(navigator.mediaSession.metadata).toBe(first);
  });

  test('Keeps playbackState paused when the pause lock is active', () => {
    engagePauseLock('user');
    teslaSetMetadataFromTrack({
      title: 'Hungry for Life',
      artist: 'April Art',
      album: 'Fairground',
    });

    expect(navigator.mediaSession.metadata?.title).toBe('Hungry for Life');
    expect(navigator.mediaSession.playbackState).toBe('paused');
    clearPauseLock('test-cleanup');
  });
});
