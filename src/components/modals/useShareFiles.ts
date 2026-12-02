import { useCallback, useLayoutEffect, useRef, useState } from "react";

/** Keep the file selection, password check and outstanding requests scoped to one share. */
export function useShareFiles<T>(
  source: string,
  load: (source: string, password?: string) => Promise<T>,
  fileIds: (share: T) => string[],
  onLoaded: (share: T, hasFiles: boolean) => void,
  onError: (message: string) => void,
  initialPassword?: string
) {
  const [info, setInfo] = useState<T | null>(null);
  const [selectedIds, setSelectedIds] = useState(new Set<string>());
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [listingPassword, setListingPassword] = useState<string>();
  const callbacks = useRef({ load, fileIds, onLoaded, onError });
  callbacks.current = { load, fileIds, onLoaded, onError };
  const revision = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const requestedPassword = useRef<string | undefined>(undefined);

  const inspect = useCallback(async (password = initialPassword, manualSelectionLoad?: typeof load) => {
    if (!source) return;
    window.clearTimeout(timer.current);
    const request = ++revision.current;
    requestedPassword.current = password;
    setLoading(true);
    setError(undefined);
    try {
      const share = await (manualSelectionLoad ?? callbacks.current.load)(source, password);
      if (revision.current !== request) return;
      const ids = callbacks.current.fileIds(share);
      setInfo(share);
      setSelectedIds(new Set(manualSelectionLoad ? [] : ids));
      setListingPassword(ids.length > 0 ? password : undefined);
      setOpen(true);
      callbacks.current.onLoaded(share, ids.length > 0);
    } catch (cause) {
      if (revision.current !== request) return;
      const message = cause instanceof Error ? cause.message : String(cause);
      setError(message);
      callbacks.current.onError(message);
    } finally {
      if (revision.current === request) setLoading(false);
    }
  }, [source, initialPassword]);

  useLayoutEffect(() => {
    setInfo(null);
    setSelectedIds(new Set());
    setOpen(false);
    setLoading(false);
    setError(undefined);
    setListingPassword(undefined);
    requestedPassword.current = undefined;
    if (source) timer.current = window.setTimeout(() => void inspect(), 350);
    return () => {
      ++revision.current;
      window.clearTimeout(timer.current);
    };
  }, [source, inspect]);

  const inspectForIndividualSelection = (loadVisible: typeof load) => inspect(requestedPassword.current, loadVisible);
  return { info, selectedIds, setSelectedIds, open, setOpen, loading, error, listingPassword, inspect, inspectForIndividualSelection };
}
