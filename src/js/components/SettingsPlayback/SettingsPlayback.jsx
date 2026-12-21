// ======================================================================
// IMPORTS
// ======================================================================

import { useDispatch, useSelector } from 'react-redux';

import SettingsList from 'js/components/SettingsList/SettingsList';
import { normalizePrebufferTrackCount } from 'js/services/trackPrebuffer';

// ======================================================================
// COMPONENT
// ======================================================================

export const SettingsPlayback = () => {
  return (
    <>
      <GeneralSettings />
      <RepeatSettings />
      <PrebufferAndGaplessSettings />
      <ServerSettings />
    </>
  );
};

//
// GENERAL
//

const GeneralSettings = () => {
  const switchToTrackViewOnArtistPlay = useSelector(({ sessionModel }) => sessionModel.switchToTrackViewOnArtistPlay);
  const autoPlayPreviousAlbumOnAlbumEnd = useSelector(
    ({ sessionModel }) => sessionModel.autoPlayPreviousAlbumOnAlbumEnd
  );
  const autoPlayNextAlbumByReleaseYear = useSelector(({ sessionModel }) => sessionModel.autoPlayNextAlbumByReleaseYear);
  const optionPauseWhenHiddenOrClosed = useSelector(
    ({ sessionModel }) => sessionModel.optionPauseWhenHiddenOrClosed !== false
  );

  const menuItems = [
    {
      key: 'switchToTrackViewOnArtistPlay',
      label: 'Switch to track view when playing from artist page.',
      description:
        'When enabled, if you start artist playback from an artist page while in grid or list view, the app will switch to track view and highlight the currently playing track. When disabled, it will keep you in grid or list view instead.',
      state: switchToTrackViewOnArtistPlay,
    },
    {
      key: 'autoPlayPreviousAlbumOnAlbumEnd',
      label: 'Automatically continue with another album by the same artist.',
      description: '',
      state: autoPlayPreviousAlbumOnAlbumEnd,
    },
    {
      key: 'autoPlayNextAlbumByReleaseYear',
      label: 'Play the next album by release year (disable for previous album).',
      description: '',
      state: autoPlayNextAlbumByReleaseYear,
      disabled: !autoPlayPreviousAlbumOnAlbumEnd,
    },
    {
      key: 'optionPauseWhenHiddenOrClosed',
      label: 'Pause playback when hidden or closed.',
      description:
        'Automatically pauses playback when the app or browser is minimized, hidden, or closed, and resumes when you return. Manual pauses are preserved.',
      state: optionPauseWhenHiddenOrClosed,
    },
  ];

  return <SettingsList title="General" menuItems={menuItems} />;
};

//
// REPEAT
//

const RepeatSettings = () => {
  const disableRepeatOnceOnTrackChange = useSelector(({ sessionModel }) => sessionModel.disableRepeatOnceOnTrackChange);
  const disableRepeatOnceOnSourceChange = useSelector(
    ({ sessionModel }) => sessionModel.disableRepeatOnceOnSourceChange
  );
  const revertRepeatOnceToRepeatAll = useSelector(({ sessionModel }) => sessionModel.revertRepeatOnceToRepeatAll);

  const menuItems = [
    {
      key: 'disableRepeatOnceOnTrackChange',
      label: 'Disable "repeat 1" mode when changing tracks.',
      description: '',
      state: disableRepeatOnceOnTrackChange,
    },
    {
      key: 'disableRepeatOnceOnSourceChange',
      label: 'Disable "repeat 1" mode when loading a new album or playlist.',
      description: '',
      state: disableRepeatOnceOnSourceChange,
    },
    {
      key: 'revertRepeatOnceToRepeatAll',
      label: 'When automatically disabling "repeat 1" mode (in the above scenarios) enable "repeat all" mode instead.',
      description: '',
      state: revertRepeatOnceToRepeatAll,
      disabled: !disableRepeatOnceOnTrackChange && !disableRepeatOnceOnSourceChange,
    },
  ];

  return <SettingsList title="Repeat Mode" menuItems={menuItems} />;
};

//
// SERVER
//

const ServerSettings = () => {
  const optionLogPlaybackToServer = useSelector(({ sessionModel }) => sessionModel.optionLogPlaybackToServer);

  const menuItems = [
    {
      key: 'optionLogPlaybackToServer',
      label: 'Log playback events to server.',
      description:
        'This is used to tell your media server what is currently playing. Your server may use this information for things like updating play counts and tracking usage.',
      state: optionLogPlaybackToServer,
    },
  ];

  return <SettingsList title="Server" menuItems={menuItems} />;
};

//
// PRE-BUFFERING & GAPLESS PLAYBACK
//

const PrebufferAndGaplessSettings = () => {
  const dispatch = useDispatch();
  const prebufferTrackCount = useSelector(({ sessionModel }) =>
    normalizePrebufferTrackCount(sessionModel.prebufferTrackCount)
  );
  const optionGaplessPlayback = useSelector(({ sessionModel }) => sessionModel.optionGaplessPlayback !== false);

  const menuItems = [
    {
      type: 'tabGroup',
      key: 'prebufferTrackCount',
      label: 'Pre-buffer upcoming tracks',
      description:
        'Downloads upcoming songs sequentially into local memory so playback continues seamlessly through cellular dead zones and border roaming. Uses a ~150 MB budget for 1–2 songs (~200 MB for 3 songs); Track +1 is always buffered.',
      state: prebufferTrackCount,
      options: [
        { value: 1, label: '1 song' },
        { value: 2, label: '2 songs (Default)' },
        { value: 3, label: '3 songs' },
      ],
      onChange: (value) => {
        dispatch.sessionModel.setSessionState({ prebufferTrackCount: normalizePrebufferTrackCount(value) });
        dispatch.playerModel.updateNextTrack();
      },
    },
    {
      key: 'optionGaplessPlayback',
      label: 'Gapless playback',
      description:
        'Uses sample-accurate Web Audio scheduling for pre-buffered tracks (ideal for live and concept albums in FLAC), automatically falling back to standard audio playback for very long files or transcoded streams.',
      state: optionGaplessPlayback,
      onChange: (value) => {
        dispatch.sessionModel.setSessionState({ optionGaplessPlayback: Boolean(value) });
        dispatch.playerModel.updateNextTrack();
      },
    },
  ];

  return <SettingsList title="Gapless Playback & Pre-Buffering" menuItems={menuItems} />;
};

// ======================================================================
// EXPORT
// ======================================================================

export default SettingsPlayback;
