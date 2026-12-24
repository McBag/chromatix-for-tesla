import { useEffect, useRef, useState } from 'react';
import { useSelector } from 'react-redux';

import * as bridge from 'js/services/bridge';
import {
  bootstrapRemoteTokenFromHash,
  createRemoteControlClient,
  getRemoteToken,
  RemoteControlClient,
  subscribeRemoteToken,
} from 'js/services/remoteControl';
import store from 'js/store/store';

const useRemoteControl = (): null => {
  const [token, setToken] = useState<string | null>(() => bootstrapRemoteTokenFromHash() || getRemoteToken());
  const clientRef = useRef<RemoteControlClient | null>(null);

  // Subscribe to compact playback state changes to report state back to server
  const playerPlaying = useSelector(({ playerModel }: any) => playerModel.playerPlaying);
  const playerLoading = useSelector(({ playerModel }: any) => playerModel.playerLoading);
  const playingShuffle = useSelector(({ sessionModel }: any) => sessionModel.playingShuffle);
  const playingRepeatOnce = useSelector(({ sessionModel }: any) => sessionModel.playingRepeatOnce);
  const playingRepeatAll = useSelector(({ sessionModel }: any) => sessionModel.playingRepeatAll);
  const playingTrackIndex = useSelector(({ sessionModel }: any) => sessionModel.playingTrackIndex);
  const playingTrackCount = useSelector(({ sessionModel }: any) => sessionModel.playingTrackCount);
  const playingAlbumId = useSelector(({ sessionModel }: any) => sessionModel.playingAlbumId);

  useEffect(() => {
    return subscribeRemoteToken((nextToken) => {
      setToken(nextToken);
    });
  }, []);

  useEffect(() => {
    if (!token) {
      if (clientRef.current) {
        clientRef.current.stop();
        clientRef.current = null;
      }
      return;
    }

    const client = createRemoteControlClient({
      token,
      deps: {
        getState: () => store.getState(),
        dispatch: store.dispatch,
        searchLibraryResults: (query: string) => bridge.searchLibraryResults(query),
        getAlbumTracks: (libraryId: string, albumId: string) => bridge.getAlbumTracks(libraryId, albumId),
      },
    });
    clientRef.current = client;
    client.start();

    return () => {
      client.stop();
      if (clientRef.current === client) {
        clientRef.current = null;
      }
    };
  }, [token]);

  useEffect(() => {
    clientRef.current?.notifyStateChange();
  }, [
    playerPlaying,
    playerLoading,
    playingShuffle,
    playingRepeatOnce,
    playingRepeatAll,
    playingTrackIndex,
    playingTrackCount,
    playingAlbumId,
  ]);

  return null;
};

export default useRemoteControl;
