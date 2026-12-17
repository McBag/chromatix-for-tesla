import { useMemo } from 'react';
import { useSelector } from 'react-redux';

const useGetQueuedTracks = () => {
  const playingTrackList = useSelector(({ sessionModel }) => sessionModel.playingTrackList);
  const playingTrackIndex = useSelector(({ sessionModel }) => sessionModel.playingTrackIndex);
  const playingTrackKeys = useSelector(({ sessionModel }) => sessionModel.playingTrackKeys);
  const playingRepeatAll = useSelector(({ sessionModel }) => sessionModel.playingRepeatAll);
  const playingRepeatOnce = useSelector(({ sessionModel }) => sessionModel.playingRepeatOnce);
  const playingShuffle = useSelector(({ sessionModel }) => sessionModel.playingShuffle);

  const playingRepeatAny = playingRepeatAll || playingRepeatOnce;

  const { queueCurrent, queueUpcoming, queueRepeat } = useMemo(() => {
    const queueTrackKeys = playingTrackKeys ? playingTrackKeys.filter((_, index) => index >= playingTrackIndex) : [];
    const queueEntries = queueTrackKeys.map((key) => playingTrackList[key]);
    return {
      queueCurrent: queueEntries[0],
      queueUpcoming: queueEntries.slice(1),
      queueRepeat: playingRepeatAny && playingTrackKeys ? playingTrackKeys.map((key) => playingTrackList[key]) : [],
    };
  }, [playingTrackList, playingTrackIndex, playingTrackKeys, playingRepeatAny]);

  return {
    playingTrackIndex,
    playingTrackKeys,
    playingRepeatAny,
    playingShuffle,

    queueCurrent,
    queueUpcoming,
    queueRepeat,
  };
};

export default useGetQueuedTracks;
