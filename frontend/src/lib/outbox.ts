export type StockChange = {
  key: string;
  user: string;
  orgID: string;
  itemID: string;
  name: string;
  delta: number;
  reason: string;
  at: string;
  problem?: string;
  attempted?: boolean;
  undoes?: string;
  checked?: boolean;
};

export type NewChange = Omit<StockChange, "key" | "at" | "problem" | "attempted" | "checked">;

export type SendResult = { applied: number } | "offline" | "later" | { problem: string };

type OutboxOptions = {
  store: (json: string) => void;
  send: (change: StockChange) => Promise<SendResult>;
  user: () => string;
  onChange: () => void;
};

const MERGE_MS = 1000;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const TOO_OLD = "Made more than 7 days ago. Check the stock before you send it.";

function isStockChange(value: unknown): value is StockChange {
  const change = value as StockChange | null;
  return (
    typeof change === "object" &&
    change !== null &&
    [change.key, change.user, change.orgID, change.itemID, change.name, change.reason, change.at].every((text) => typeof text === "string") &&
    Number.isInteger(change.delta)
  );
}

export function createOutbox({ store, send, user, onChange }: OutboxOptions) {
  let changes: readonly StockChange[] = [];
  let running: Promise<void> | null = null;
  const open = new Map<string, ReturnType<typeof setTimeout>>();
  const applied = new Map<string, number>();

  function set(next: readonly StockChange[]) {
    changes = next;
    store(JSON.stringify(next));
    onChange();
  }

  function close(key: string) {
    clearTimeout(open.get(key));
    open.delete(key);
  }

  function justTapped(change: NewChange): StockChange | undefined {
    const last = changes
      .filter((entry) => entry.itemID === change.itemID && entry.orgID === change.orgID && entry.user === change.user)
      .at(-1);
    return last && open.has(last.key) && last.reason === change.reason && !last.undoes && !change.undoes ? last : undefined;
  }

  function add(change: NewChange): StockChange {
    const merge = justTapped(change);
    const entry: StockChange = {
      ...change,
      key: merge?.key ?? crypto.randomUUID(),
      delta: (merge?.delta ?? 0) + change.delta,
      at: new Date().toISOString(),
    };
    close(entry.key);
    if (entry.delta) {
      open.set(entry.key, setTimeout(() => {
        open.delete(entry.key);
        void drain();
      }, MERGE_MS));
    }
    const others = merge ? changes.map((old) => (old === merge ? entry : old)) : [...changes, entry];
    set(entry.delta ? others : others.filter((old) => old !== entry));
    return entry;
  }

  function remove(key: string) {
    close(key);
    set(changes.filter((change) => change.key !== key));
  }

  function undo({ key, user: owner, orgID, itemID, name }: StockChange): StockChange | null {
    const change = changes.find((entry) => entry.key === key);
    if (change && (change.problem || !change.attempted)) {
      remove(key);
      return null;
    }
    const delta = -(change?.delta ?? applied.get(key) ?? 0);
    return delta ? add({ user: owner, orgID, itemID, name, reason: "Undo", delta, undoes: key }) : null;
  }

  function retry(key: string) {
    set(changes.map((change) => (change.key === key ? { ...change, problem: undefined, checked: true } : change)));
    void drain();
  }

  async function run() {
    const held = new Set<string>();
    for (;;) {
      const next = changes.find(
        (change) => !change.problem && change.user === user() && !open.has(change.key) && !held.has(change.itemID),
      );
      if (!next) return;
      let result: SendResult = { problem: TOO_OLD };
      const old = Date.now() - Date.parse(next.at) > MAX_AGE_MS;
      // Its undo is waiting: the server may have saved it, and sending both always ends where the user wanted.
      const undone = changes.some((change) => change.undoes === next.key);
      if (!old || next.checked || undone) {
        if (!next.attempted) set(changes.map((change) => (change === next ? { ...change, attempted: true } : change)));
        result = await send(next).catch((): SendResult => "later");
      }
      if (result === "offline") return;
      if (result === "later") held.add(next.itemID);
      else if ("applied" in result) {
        const done = result.applied;
        applied.set(next.key, done);
        set(
          changes
            .filter((change) => change.key !== next.key)
            .map((change) => (change.undoes === next.key ? { ...change, delta: -done, checked: old || change.checked } : change))
            .filter((change) => change.delta !== 0),
        );
      } else {
        const { problem } = result;
        set(
          changes
            .filter((change) => change.undoes !== next.key)
            .map((change) => (change.key === next.key ? { ...change, problem } : change)),
        );
      }
    }
  }

  function drain(): Promise<void> {
    running ??= run().finally(() => {
      running = null;
    });
    return running;
  }

  return {
    add,
    remove,
    putBack: (change: StockChange) => set([...changes.filter(({ key }) => key !== change.key), change]),
    undo,
    retry,
    drain,
    flush(): Promise<void> {
      for (const key of [...open.keys()]) close(key);
      return drain();
    },
    list: () => changes.filter((change) => change.user === user()),
    forget: () => set(changes.filter((change) => change.user !== user())),
    restore(json: string) {
      const saved: unknown = JSON.parse(json);
      if (Array.isArray(saved)) changes = saved.filter(isStockChange);
    },
  };
}

export class UnreadableListError extends Error {}

export async function openKeptList(
  read: () => Promise<string | null>,
  write: (json: string) => Promise<void>,
  restore: (json: string) => void,
): Promise<(json: string) => Promise<void>> {
  try {
    const json = await read();
    if (json) restore(json);
    return write;
  } catch {
    return () => Promise.reject(new UnreadableListError());
  }
}

export function withChanges(quantity: number, changes: readonly StockChange[]): number {
  return changes.reduce((sum, change) => Math.max(0, sum + change.delta), quantity);
}
