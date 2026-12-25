// ======================================================================
// IMPORTS
// ======================================================================

import { useEffect, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import { Button, FormInput, Icon } from 'js/components';
import SettingsList from 'js/components/SettingsList/SettingsList';
import listStyle from 'js/components/SettingsList/SettingsList.module.scss';
import {
  claimRemotePairingCode,
  getRemoteStatus,
  getRemoteToken,
  isRemoteEnabled,
  normalizePairingCode,
  setRemoteEnabled,
  setRemoteToken,
  subscribeRemoteEnabled,
  subscribeRemoteStatus,
  subscribeRemoteToken,
} from 'js/services/remoteControl';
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
      <RemoteControlSettings />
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

//
// REMOTE CONTROL
//

const RemoteControlSettings = () => {
  const [enabled, setEnabled] = useState(() => isRemoteEnabled());
  const [storedToken, setStoredToken] = useState(() => getRemoteToken());
  const [inputValue, setInputValue] = useState('');
  const [status, setStatus] = useState(() => getRemoteStatus());
  const [pairingCode, setPairingCode] = useState('');
  const [pairingBusy, setPairingBusy] = useState(false);
  const [pairingMessage, setPairingMessage] = useState('');

  useEffect(() => {
    const unsubEnabled = subscribeRemoteEnabled((nextEnabled) => setEnabled(nextEnabled));
    const unsubToken = subscribeRemoteToken((nextToken) => setStoredToken(nextToken));
    const unsubStatus = subscribeRemoteStatus((nextStatus) => setStatus(nextStatus));
    return () => {
      unsubEnabled();
      unsubToken();
      unsubStatus();
    };
  }, []);

  const statusText = !storedToken ? 'Inactive' : status === 'unauthorized' ? 'Unauthorized (check token)' : 'Active';

  const handleToggle = () => {
    setRemoteEnabled(!enabled);
  };

  const handleSave = () => {
    const saved = setRemoteToken(inputValue);
    if (saved) {
      setRemoteEnabled(true);
      setInputValue('');
    }
  };

  const handleClear = () => {
    setRemoteToken(null);
    setInputValue('');
    setPairingMessage('');
  };

  const pairingReady = normalizePairingCode(pairingCode).length === 6;

  const handlePair = async () => {
    if (!pairingReady || pairingBusy) return;
    setPairingBusy(true);
    setPairingMessage('Pairing…');
    const result = await claimRemotePairingCode(pairingCode);
    setPairingBusy(false);
    setPairingMessage(result.message);
    if (result.ok) {
      setPairingCode('');
    }
  };

  return (
    <div className="settingsGroup">
      <div className={listStyle.title}>Remote Control</div>
      <div className={listStyle.list}>
        <div className={listStyle.listEntry} data-focus-outline>
          <label className={listStyle.checkboxLabel}>
            <input id="setting-remoteControlEnabled" type="checkbox" checked={enabled} onChange={handleToggle} />
            <span aria-hidden="true" className={listStyle.checkboxIndicator}>
              {enabled && <Icon icon="CheckIcon" cover stroke strokeWidth={2} />}
            </span>
            <div>
              <div className={listStyle.label}>Enable Remote Control</div>
              <div className={listStyle.description}>
                Optional — requires your own server endpoint (<code>server/chromatix-remote.php</code>). Stays
                completely inactive when disabled.
              </div>
            </div>
          </label>
        </div>
        {enabled && (
          <div className={listStyle.listEntry}>
            <div className={listStyle.label}>Status: {statusText}</div>
            <div className={listStyle.description}>
              {storedToken ? 'A remote control token is stored in this browser.' : 'No remote control token stored.'}
            </div>
            <div className={listStyle.label} style={{ marginTop: 12 }}>
              Pair with a 6-digit code
            </div>
            <div className={listStyle.description}>
              Generate a one-time code with the remote control token, then enter it here. The code expires after a few
              minutes and can only be used once.
            </div>
            <div className={listStyle.field} style={{ maxWidth: 220 }}>
              <FormInput
                id="setting-remoteControlPairingCode"
                type="text"
                inputMode="numeric"
                maxLength={7}
                autoComplete="one-time-code"
                value={pairingCode}
                placeholder="6-digit code"
                onChange={(value) => {
                  setPairingCode(value);
                  if (pairingMessage) setPairingMessage('');
                }}
              />
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 10 }}>
              <Button size="small" disabled={!pairingReady || pairingBusy} onClick={handlePair}>
                Pair
              </Button>
              {pairingMessage && (
                <span className={listStyle.description} role="status" aria-live="polite">
                  {pairingMessage}
                </span>
              )}
            </div>
            <div className={listStyle.label} style={{ marginTop: 16 }}>
              Or enter the remote control token manually
            </div>
            <div className={listStyle.field} style={{ maxWidth: 420 }}>
              <FormInput
                id="setting-remoteControlToken"
                type="password"
                value={inputValue}
                placeholder={storedToken ? 'Enter new token to replace' : 'Enter remote control token'}
                autoComplete="off"
                onChange={(value) => setInputValue(value)}
              />
            </div>
            <div style={{ display: 'flex', gap: 10, marginTop: 10 }}>
              <Button size="small" disabled={!inputValue.trim()} onClick={handleSave}>
                Save Token
              </Button>
              {storedToken && (
                <Button size="small" color="secondary" onClick={handleClear}>
                  Clear Token
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

// ======================================================================
// EXPORT
// ======================================================================

export default SettingsPlayback;
