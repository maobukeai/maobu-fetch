import { useCallback, useReducer, useRef } from "react";
import type { Incoming } from "./bridge";

const MAX_WAITING_SHARES = 8;

interface Draft {
  key: number;
  input: Incoming;
}

interface Queue {
  drafts: Draft[];
  rejected: number;
}

type Action =
  | { type: "open" | "share" | "replace"; draft: Draft }
  | { type: "close"; key: number };

function update(queue: Queue, action: Action): Queue {
  switch (action.type) {
    case "open":
      if (queue.drafts.length) return queue;
      return { ...queue, drafts: [action.draft] };
    case "replace":
      return { ...queue, drafts: [action.draft, ...queue.drafts.slice(1)] };
    case "share":
      if (queue.drafts.length > MAX_WAITING_SHARES) return { ...queue, rejected: queue.rejected + 1 };
      return { ...queue, drafts: [...queue.drafts, action.draft] };
    case "close":
      if (queue.drafts[0]?.key !== action.key) return queue;
      return { ...queue, drafts: queue.drafts.slice(1) };
  }
}

export function useComposerQueue() {
  const [queue, dispatch] = useReducer(update, { drafts: [], rejected: 0 });
  const key = useRef(0);
  const present = useCallback((input: Incoming, type: "open" | "share" | "replace") => {
    dispatch({ type, draft: { key: ++key.current, input } });
  }, []);
  const close = useCallback((draftKey: number) => dispatch({ type: "close", key: draftKey }), []);

  return {
    draft: queue.drafts[0],
    waiting: Math.max(0, queue.drafts.length - 1),
    rejected: queue.rejected,
    present,
    close,
  };
}
