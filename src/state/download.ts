/** Hands a file to the browser to save: the one way out for every export. */
import { canTakeOut, LOOK_ONLY_REASON } from './lookOnly';
import { useStore } from './store';

export const downloadFile = (name: string, data: Uint8Array | string, mime: string): void => {
  const s = useStore.getState();
  if (!canTakeOut(s)) return s.setNotice(LOOK_ONLY_REASON);
  const url = URL.createObjectURL(new Blob([data as BlobPart], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
