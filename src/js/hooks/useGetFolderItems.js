import { useEffect, useMemo } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import { sortList } from 'js/utils';
import * as bridge from 'js/services/bridge';
import useSortOptions from './useSortOptions';

const useGetFolderItems = (folderId) => {
  const dispatch = useDispatch();

  const currentLibrary = useSelector(({ sessionModel }) => sessionModel.currentLibrary);

  const viewFolders = useSelector(({ sessionModel }) => sessionModel.viewFolders);
  const sortFolders = useSelector(({ sessionModel }) => sessionModel.sortFolders);
  const orderFolders = useSelector(({ sessionModel }) => sessionModel.orderFolders);

  const colFoldersKind = useSelector(({ sessionModel }) => sessionModel.colFoldersKind);

  const optionFoldersOnTop = useSelector(({ sessionModel }) => sessionModel.optionFoldersOnTop);
  const sortOptions = useSortOptions();

  // prevent sorting by a hidden field
  const allowedSort = {
    sortOrder: true,
    title: true,
    kind: viewFolders === 'list' && colFoldersKind,
  };
  const actualSortFolders = allowedSort[sortFolders] ? sortFolders : 'title';
  const actualOrderFolders = allowedSort[sortFolders] ? orderFolders : 'asc';

  const libraryId = currentLibrary?.libraryId;
  const folderItems = useSelector(({ appModel }) => appModel.allFolderItems?.[libraryId + '-' + folderId] ?? null);

  const { sortedWithFoldersOnTop, folderOrder } = useMemo(() => {
    if (!folderItems) {
      return { sortedWithFoldersOnTop: null, folderOrder: undefined };
    }
    const sorted = sortList({
      entries: folderItems,
      options: actualSortFolders,
      direction: actualOrderFolders,
      ...sortOptions,
    });

    const ordered =
      actualSortFolders === 'kind' || !optionFoldersOnTop
        ? sorted
        : [...sorted].sort((a, b) => {
            if (a.kind === 'aaafolder' && b.kind !== 'aaafolder') return -1;
            if (a.kind !== 'aaafolder' && b.kind === 'aaafolder') return 1;
            return 0;
          });

    let sortedTrackNumber = 0;
    const withNumbers = ordered.map((item) => {
      if (item.kind === 'track') {
        sortedTrackNumber++;
        return { ...item, sortedTrackNumber };
      }
      return item;
    });

    const tracksOnly = sorted.filter((entry) => entry.kind === 'track');
    return {
      sortedWithFoldersOnTop: withNumbers,
      folderOrder: tracksOnly.map((entry) => entry.trackSortOrder),
    };
  }, [folderItems, actualSortFolders, actualOrderFolders, optionFoldersOnTop, sortOptions]);

  const setViewFolders = (viewFolders) => {
    dispatch.sessionModel.setSessionState({
      viewFolders,
    });
  };

  const setSortFolders = (sortFolders, orderFolders) => {
    dispatch.sessionModel.setSessionState({
      sortFolders,
      ...(orderFolders !== undefined && { orderFolders }),
    });
  };

  const setOrderFolders = (orderFolders) => {
    dispatch.sessionModel.setSessionState({
      sortFolders: actualSortFolders,
      orderFolders,
    });
  };

  const setColumnVisibility = (columnKey, columnValue) => {
    dispatch.sessionModel.setSessionState({
      [columnKey]: columnValue,
    });
  };

  useEffect(() => {
    bridge.getFolderItems(folderId);
  }, [folderId]);

  return {
    viewFolders,
    sortFolders: actualSortFolders,
    orderFolders: actualOrderFolders,
    colOptions: {
      kind: colFoldersKind,
    },
    optionFoldersOnTop,

    setViewFolders,
    setSortFolders,
    setOrderFolders,
    setColumnVisibility,

    sortedFolders: sortedWithFoldersOnTop,
    folderOrder,
  };
};

export default useGetFolderItems;
