import type { CsvRow } from "@/lib/csv";

/** The server takes this many rows per request. */
const BATCH = 100;

export type RowError = { /** Line in the file. */ line: number; field: string; message: string };
type ServerError = { /** Position in the batch, from 1. */ row: number; field: string; message: string };
export type ImportResult = {
  /** Rows the server answered for, saved or not. */
  done: number;
  inserted: number;
  errors: RowError[];
  /** Why it stopped before the end; undefined when every row was sent. */
  stopped?: unknown;
};

type Send = (rows: unknown[], key: string) => Promise<Record<string, unknown>>;

/** No answer, or a server failure: the batch may or may not have been saved. */
function answerLost(err: unknown): boolean {
  return err instanceof TypeError || Number((err as { status?: unknown }).status) >= 500;
}

/**
 * Sends a file's rows in batches. A batch without an answer goes out once more under the same key,
 * so the server adds its items only once.
 */
export async function importRows(
  rows: readonly CsvRow[],
  send: Send,
  onProgress: (done: number) => void,
  retryMs = 1500,
): Promise<ImportResult> {
  const result: ImportResult = { done: 0, inserted: 0, errors: [] };
  while (result.done < rows.length) {
    const batch = rows.slice(result.done, result.done + BATCH);
    const cells = batch.map((row) => row.cells);
    const key = crypto.randomUUID();
    try {
      const answer = await send(cells, key).catch(async (err: unknown) => {
        if (!answerLost(err)) throw err;
        await new Promise((resolve) => setTimeout(resolve, retryMs));
        return send(cells, key);
      });
      result.inserted += Number(answer.inserted) || 0;
      for (const { row, field, message } of (answer.errors as ServerError[] | undefined) ?? []) {
        result.errors.push({ line: batch[row - 1]?.line ?? 0, field, message });
      }
    } catch (err: unknown) {
      result.stopped = err;
      return result;
    }
    result.done += batch.length;
    onProgress(result.done);
  }
  return result;
}
