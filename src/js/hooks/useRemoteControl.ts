import { useEffect, useRef } from 'react';
import { useSelector } from 'react-redux';

import * as bridge from 'js/services/bridge';
import {
  bootstrapRemoteTokenFromHash,
  createRemoteControlManager,
  RemoteControlManager,
} from 'js/services/remoteControl';
import store from 'js/store/store';

const useRemoteControl = (): null => {
  const managerRef = useRef<RemoteControlManager | null>(null);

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
    bootstrapRemoteTokenFromHash();

    const manager = createRemoteControlManager({
      deps: {
        getState: () => store.getState(),
        dispatch: store.dispatch,
        searchLibraryResults: (query: string) => bridge.searchLibraryResults(query),
        getAlbumTracks: (libraryId: string, albumId: string) => bridge.getAlbumTracks(libraryId, albumId),
      },
    });
    managerRef.current = manager;
    manager.start();

    return () => {
      manager.stop();
      if (managerRef.current === manager) {
        managerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    managerRef.current?.notifyStateChange();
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
