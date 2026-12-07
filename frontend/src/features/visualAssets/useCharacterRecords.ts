import { useEffect, useRef, useState } from "react";

export type CharacterRequest = (action: Record<string, unknown>) => Promise<unknown>;
export type CharacterAsset = { id: number; name: string };
export type RecordPage<Entry, Cursor> = { entries: Entry[]; next: Cursor | null };

export function useCharacterRecords<Entry, Cursor>(
  read: (cursor?: Cursor) => Promise<RecordPage<Entry, Cursor>>,
  revision = 0,
) {
  const [page, setPage] = useState<RecordPage<Entry, Cursor>>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const generation = useRef(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload explicitly refetches the first page.
  useEffect(() => {
    const requestGeneration = ++generation.current;
    setLoading(true);
    setError(false);
    void read().then(
      (result) => {
        if (generation.current !== requestGeneration) return;
        setPage(result);
        setLoading(false);
      },
      () => {
        if (generation.current !== requestGeneration) return;
        setError(true);
        setLoading(false);
      },
    );
    return () => {
      generation.current += 1;
    };
  }, [read, refresh, revision]);

  async function more() {
    if (loading || page?.next == null) return;
    const requestGeneration = generation.current;
    setLoading(true);
    setError(false);
    try {
      const next = await read(page.next);
      if (generation.current === requestGeneration) {
        setPage({ entries: [...page.entries, ...next.entries], next: next.next });
      }
    } catch {
      if (generation.current === requestGeneration) setError(true);
    } finally {
      if (generation.current === requestGeneration) setLoading(false);
    }
  }

  function reload() {
    // Invalidate pending page loads before the first-page refresh effect runs.
    generation.current += 1;
    setRefresh((value) => value + 1);
  }

  return { page, loading, error, more, reload };
}
