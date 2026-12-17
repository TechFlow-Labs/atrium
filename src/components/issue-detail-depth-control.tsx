"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useState, useTransition, type ReactNode } from "react";
import { issueDetailDepthAction } from "@/app/actions";
import { Button } from "@/components/ui/button";
import {
  ISSUE_DETAIL_DEPTHS,
  ISSUE_DETAIL_DEPTH_HINTS,
  ISSUE_DETAIL_DEPTH_LABELS,
  type IssueDetailDepth,
} from "@/lib/issue-detail-depth";
import { cn } from "@/lib/utils";

type IssueDetailDepthContextValue = {
  depth: IssueDetailDepth;
  pending: boolean;
  setDepth: (depth: IssueDetailDepth) => void;
};

const IssueDetailDepthContext = createContext<IssueDetailDepthContextValue | null>(null);

export function IssueDetailDepthProvider({
  initial,
  children,
}: {
  initial: IssueDetailDepth;
  children: ReactNode;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [pendingDepth, setPendingDepth] = useState<IssueDetailDepth | null>(null);
  const [seenInitial, setSeenInitial] = useState(initial);
  // Drop the optimistic choice once the saved preference matches it.
  if (initial !== seenInitial) {
    setSeenInitial(initial);
    if (pendingDepth === initial) setPendingDepth(null);
  }
  const depth = pendingDepth ?? initial;

  const setDepth = useCallback((next: IssueDetailDepth) => {
    if (next === depth) return;
    setPendingDepth(next);
    const formData = new FormData();
    formData.set("issueDetailDepth", next);
    startTransition(async () => {
      try {
        await issueDetailDepthAction(formData);
        router.refresh();
      } catch {
        setPendingDepth((latest) => (latest === next ? null : latest));
      }
    });
  }, [depth, router]);

  return (
    <IssueDetailDepthContext.Provider value={{ depth, pending, setDepth }}>
      {children}
    </IssueDetailDepthContext.Provider>
  );
}

export function useIssueDetailDepth(): IssueDetailDepth {
  return useContext(IssueDetailDepthContext)?.depth ?? "standard";
}

export function IssueDetailDepthControl() {
  const context = useContext(IssueDetailDepthContext);
  const depth = context?.depth ?? "standard";

  return (
    <div className="inline-flex items-center gap-1.5">
      <span className="text-xs text-muted" aria-hidden="true">Detail</span>
      <div
        role="group"
        aria-label="Issue detail depth"
        aria-busy={context?.pending ?? false}
        className="inline-flex items-center gap-0.5 rounded-md border bg-card p-0.5"
      >
        {ISSUE_DETAIL_DEPTHS.map((level) => {
          const selected = level === depth;
          return (
            <Button
              key={level}
              type="button"
              size="sm"
              variant="ghost"
              aria-pressed={selected}
              title={ISSUE_DETAIL_DEPTH_HINTS[level]}
              onClick={() => context?.setDepth(level)}
              className={cn(
                "h-7 px-2 text-xs",
                selected
                  ? "bg-foreground text-background hover:bg-foreground/90 hover:text-background"
                  : "text-muted hover:bg-accent hover:text-foreground",
              )}
            >
              {ISSUE_DETAIL_DEPTH_LABELS[level]}
            </Button>
          );
        })}
      </div>
    </div>
  );
}
