// Tests generated using AI

import { findCachedArtist } from './findCachedArtist';

describe('Testing "findCachedArtist" function', () => {
  test('Finds an artist in allArtists using loose string/number ID matching', () => {
    const artist = { artistId: '101', title: 'Pink Floyd', thumbSm: '/sm', thumbMd: '/md', genre: 'Rock' };
    expect(findCachedArtist({ allArtists: [artist] }, 'Artists', 101)).toBe(artist);
    expect(findCachedArtist({ allArtists: [artist] }, 'Artists', '101')).toBe(artist);
  });

  test('Preserves error404 from the primary artist list', () => {
    const missing = { artistId: '404', error404: true };
    expect(findCachedArtist({ allArtists: [missing] }, 'Artists', '404')).toBe(missing);
  });

  test('Falls back to cached collection, genre, mood, style, and tag item lists', () => {
    const artist = { artistId: '202', title: 'Radiohead', thumbSm: '/sm', country: 'UK' };
    expect(
      findCachedArtist(
        {
          allArtists: null,
          allArtistCollectionItems: { '1-c1': [artist] },
        },
        'Artists',
        '202'
      )
    ).toBe(artist);

    expect(
      findCachedArtist(
        {
          allArtists: null,
          allArtistGenreItems: { '1-g1': [artist] },
        },
        'Artists',
        '202'
      )
    ).toBe(artist);
  });

  test('Returns an instant-shell artist from searchResults when not in full artist lists', () => {
    const result = findCachedArtist(
      {
        allArtists: null,
        searchResults: [{ type: 'artist', artistId: '303', title: 'Daft Punk', thumbSm: '/dp-sm' }],
      },
      'Artists',
      '303'
    );
    expect(result).toEqual({
      artistId: '303',
      title: 'Daft Punk',
      thumbSm: '/dp-sm',
      _isShell: true,
    });
  });

  test('Returns an instant-shell artist from cached albums when navigating from an album page', () => {
    const fromAllAlbums = findCachedArtist(
      {
        allArtists: null,
        allAlbums: [{ albumId: '501', title: 'Animals', artist: 'Pink Floyd', artistId: '101' }],
      },
      'Artists',
      '101'
    );
    expect(fromAllAlbums).toEqual({ artistId: '101', title: 'Pink Floyd', _isShell: true });

    const fromRelated = findCachedArtist(
      {
        allArtists: null,
        allAlbums: null,
        allArtistRelatedAlbums: {
          '1-999': [{ title: 'Live', related: [{ albumId: '502', artist: 'Muse', artistId: '777' }] }],
        },
      },
      'Artists',
      '777'
    );
    expect(fromRelated).toEqual({ artistId: '777', title: 'Muse', _isShell: true });
  });

  test('Returns null when artist is unknown or inputs are empty', () => {
    expect(findCachedArtist(null, 'Artists', '101')).toBeNull();
    expect(findCachedArtist({ allArtists: [] }, 'Artists', null)).toBeNull();
    expect(findCachedArtist({ allArtists: [{ artistId: '1', title: 'Other' }] }, 'Artists', '999')).toBeNull();
  });
});
