import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

type Settled<T> = { status: "success"; data: T } | { status: "error"; error: unknown };
export type RequestState<T> = Settled<T> | { status: "loading" } | { status: "idle" };

export function useKeyedRequest<T>(key: string | null, load: (signal: AbortSignal) => Promise<T>) {
  const [revision, setRevision] = useState(0);
  const token = useMemo(() => ({}), [key, revision]);
  const [settled, setSettled] = useState<{ token: object; state: Settled<T> }>();
  const [lastData, setLastData] = useState<T>();
  const loader = useRef(load);
  const committedToken = useRef<object | null>(null);
  useLayoutEffect(() => { loader.current = load; });
  useLayoutEffect(() => {
    committedToken.current = token;
    return () => { committedToken.current = null; };
  }, [token]);

  useEffect(() => {
    if (key === null) return;
    const controller = new AbortController();
    const { signal } = controller;
    const request = loader.current;
    const active = () => !signal.aborted && committedToken.current === token;
    // StrictMode can dispose the initial effect before IPC is issued.
    void Promise.resolve().then(async () => {
      if (!active()) return;
      try {
        const data = await request(signal);
        if (!active()) return;
        setLastData(() => data);
        setSettled({ token, state: { status: "success", data } });
      } catch (error) {
        if (active()) setSettled({ token, state: { status: "error", error } });
      }
    });
    return () => controller.abort();
  }, [key, token]);

  const state: RequestState<T> = key === null ? { status: "idle" }
    : settled?.token === token ? settled.state : { status: "loading" };
  const retry = useCallback(() => setRevision(value => value + 1), []);
  return { state, lastData, retry };
}

export function useRequestError<T>(state: RequestState<T>, onError: (error: unknown) => void) {
  const handleError = useRef(onError);
  useLayoutEffect(() => { handleError.current = onError; });
  const failure = state.status === "error" ? state : null;
  useEffect(() => {
    if (failure) handleError.current(failure.error);
  }, [failure]);
}
