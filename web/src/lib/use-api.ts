import { useEffect, useState } from 'react';
import type { z } from 'zod';
import { type ApiError, getJson, toApiError } from '../api';

interface Loaded<T> {
  readonly url: string | null;
  readonly version: number;
  readonly data: T | undefined;
  readonly error: ApiError | undefined;
}

/**
 * Loads `url` and validates it with `schema` whenever the URL or `version` changes. While a new
 * request runs, the previous data stays available (shown dimmed), so the layout does not jump.
 */
export function useApi<S extends z.ZodType>(url: string | null, schema: S, version = 0) {
  const [state, setState] = useState<Loaded<z.output<S>>>({
    url: null,
    version: -1,
    data: undefined,
    error: undefined,
  });

  useEffect(() => {
    if (url === null) return;
    const controller = new AbortController();
    getJson(url, schema, controller.signal).then(
      (data) => {
        setState({ url, version, data, error: undefined });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setState({ url, version, data: undefined, error: toApiError(error) });
        }
      },
    );
    return () => {
      controller.abort();
    };
  }, [url, schema, version]);

  const current = state.url === url && state.version === version;
  return {
    data: state.data,
    error: current ? state.error : undefined,
    loading: url !== null && !current,
  };
}
