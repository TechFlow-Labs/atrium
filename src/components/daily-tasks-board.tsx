"use client";

import { useActionState, useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { Link2, Plus } from "lucide-react";
import {
  createDailyTaskAction,
  dropDailyTaskAction,
  finishDailyTaskAction,
  searchDailyTaskIssuesAction,
  updateDailyTaskAction,
  type ActionState,
} from "@/app/actions";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input, Label } from "@/components/ui/field";
import { MenuSelect, type MenuSelectOption } from "@/components/ui/menu-select";
import { Badge } from "@/components/ui/badge";
import type { DailyIssueOption, DailyTaskItem } from "@/lib/daily-tasks";
import { cn } from "@/lib/utils";

const NONE = "";

function issueOptions(issues: DailyIssueOption[], selectedId: string, pinned: DailyIssueOption | null): MenuSelectOption[] {
  const merged = [...issues];
  if (pinned && selectedId === pinned.id && !merged.some((issue) => issue.id === pinned.id)) {
    merged.unshift(pinned);
  }
  return [
    { value: NONE, label: "No project issue", description: "Stays off the project issue" },
    ...merged.map((issue) => ({
      value: issue.id,
      label: issue.title,
      description: issue.projectName,
    })),
  ];
}

function IssueLinkControl({
  workspaceId,
  recent,
  pinned,
  value,
  onValueChange,
  id,
}: {
  workspaceId: string;
  recent: DailyIssueOption[];
  pinned: DailyIssueOption | null;
  value: string;
  onValueChange: (value: string) => void;
  id: string;
}) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<DailyIssueOption[]>([]);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<DailyIssueOption | null>(pinned);
  const [searching, startSearch] = useTransition();

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) return;
    let cancelled = false;
    const handle = window.setTimeout(() => {
      startSearch(async () => {
        const result = await searchDailyTaskIssuesAction(workspaceId, trimmed);
        if (cancelled) return;
        if ("error" in result) {
          setSearchError(result.error);
          setHits([]);
          return;
        }
        setSearchError(null);
        setHits(result.issues);
      });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [workspaceId, query]);

  const options = useMemo(() => {
    const selected = value && chosen?.id === value ? chosen : pinned;
    return issueOptions(query.trim() ? hits : recent, value, selected);
  }, [chosen, hits, pinned, query, recent, value]);

  return (
    <div className="grid gap-2">
      <Label htmlFor={`${id}-search`}>Project issue</Label>
      <Input
        id={`${id}-search`}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Search issues"
        autoComplete="off"
      />
      <MenuSelect
        id={id}
        name="taskId"
        aria-label="Project issue"
        value={value}
        onValueChange={(next) => {
          const pool = [...recent, ...hits, ...(pinned ? [pinned] : [])];
          setChosen(pool.find((issue) => issue.id === next) ?? null);
          onValueChange(next);
        }}
        options={options}
        placeholder="No project issue"
      />
      {query.trim() && searching ? <p className="text-xs text-muted">Searching…</p> : null}
      {query.trim() && searchError ? <p className="text-sm text-destructive">{searchError}</p> : null}
    </div>
  );
}

function FinishBox({ title }: { title: string }) {
  const ref = useRef<HTMLButtonElement>(null);
  return (
    <Checkbox
      ref={ref}
      checked={false}
      aria-label={`Finish ${title}`}
      onCheckedChange={(state) => {
        if (state !== true) return;
        ref.current?.form?.requestSubmit();
      }}
    />
  );
}

function DailyTaskRow({
  task,
  workspaceId,
  recentIssues,
}: {
  task: DailyTaskItem;
  workspaceId: string;
  recentIssues: DailyIssueOption[];
}) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(task.title);
  const [issueId, setIssueId] = useState(task.issue?.id ?? NONE);
  const [finishState, finishAction] = useActionState<ActionState, FormData>(finishDailyTaskAction, {});
  const [dropState, dropAction, dropping] = useActionState<ActionState, FormData>(dropDailyTaskAction, {});
  const [editState, editAction, editing] = useActionState<ActionState, FormData>(updateDailyTaskAction, {});
  const [seenNotice, setSeenNotice] = useState<string | null>(null);
  const pinned = task.issue
    ? { id: task.issue.id, title: task.issue.title, projectName: task.issue.projectName, status: "open" }
    : null;

  if (editState.notice && editState.notice !== seenNotice) {
    setSeenNotice(editState.notice);
    setOpen(false);
  }

  function openEditor(next: boolean) {
    if (next) {
      setTitle(task.title);
      setIssueId(task.issue?.id ?? NONE);
    }
    setOpen(next);
  }

  const closed = task.status !== "open";

  return (
    <li className="rounded-lg border bg-card px-3 py-3">
      <div className="flex items-start gap-3">
        {task.status === "open" ? (
          <form action={finishAction} className="mt-0.5">
            <input type="hidden" name="workspaceId" value={workspaceId} />
            <input type="hidden" name="id" value={task.id} />
            <FinishBox title={task.title} />
          </form>
        ) : task.status === "done" ? (
          <Checkbox checked disabled aria-label={`Finished ${task.title}`} className="mt-0.5" />
        ) : (
          <span className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        )}
        <div className="min-w-0 flex-1">
          <p className={cn("text-sm font-medium leading-snug", closed && "text-muted", task.status === "dropped" && "line-through")}>
            {task.title}
          </p>
          {task.issue ? (
            <p className="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-muted">
              <Link2 className="size-3.5 shrink-0" aria-hidden="true" />
              <Link href={`/tasks/${task.issue.id}`} className="truncate underline-offset-2 hover:underline">
                {task.issue.title}
              </Link>
              <span className="truncate">{task.issue.projectName}</span>
            </p>
          ) : null}
          {task.status === "done" ? (
            <Badge tone="done" className="mt-2">Finished</Badge>
          ) : task.status === "dropped" ? (
            <Badge tone="cancelled" className="mt-2">Dropped</Badge>
          ) : null}
          {finishState.error ? <p className="mt-2 text-sm text-destructive">{finishState.error}</p> : null}
          {dropState.error ? <p className="mt-2 text-sm text-destructive">{dropState.error}</p> : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button type="button" variant="ghost" size="sm" onClick={() => openEditor(true)}>
            Edit
          </Button>
          {task.status === "open" ? (
            <form action={dropAction}>
              <input type="hidden" name="workspaceId" value={workspaceId} />
              <input type="hidden" name="id" value={task.id} />
              <Button type="submit" variant="ghost" size="sm" disabled={dropping}>
                {dropping ? "Dropping…" : "Drop"}
              </Button>
            </form>
          ) : null}
        </div>
      </div>
      <Dialog open={open} onOpenChange={openEditor}>
        <DialogContent className="w-[min(100%-2rem,28rem)]">
          <DialogHeader>
            <DialogTitle>Edit task</DialogTitle>
            <DialogDescription>Change the wording, or set and clear the project issue.</DialogDescription>
          </DialogHeader>
          <form action={editAction} className="grid gap-4">
            <input type="hidden" name="workspaceId" value={workspaceId} />
            <input type="hidden" name="id" value={task.id} />
            <div>
              <Label htmlFor={`daily-title-${task.id}`}>Task</Label>
              <Input
                id={`daily-title-${task.id}`}
                name="title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                maxLength={200}
                required
                className="mt-1"
              />
            </div>
            <IssueLinkControl
              workspaceId={workspaceId}
              recent={recentIssues}
              pinned={pinned}
              value={issueId}
              onValueChange={setIssueId}
              id={`daily-issue-${task.id}`}
            />
            {editState.error ? <p className="text-sm text-destructive">{editState.error}</p> : null}
            <Button type="submit" disabled={editing}>
              {editing ? "Saving…" : "Save"}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </li>
  );
}

export function DailyTasksBoard({
  workspaceId,
  tasks,
  recentIssues,
  isToday,
}: {
  workspaceId: string;
  tasks: DailyTaskItem[];
  recentIssues: DailyIssueOption[];
  isToday: boolean;
}) {
  const [title, setTitle] = useState("");
  const [issueId, setIssueId] = useState(NONE);
  const [state, formAction, pending] = useActionState<ActionState, FormData>(createDailyTaskAction, {});
  const [seenNotice, setSeenNotice] = useState<string | null>(null);

  if (state.notice && state.notice !== seenNotice) {
    setSeenNotice(state.notice);
    setTitle("");
    setIssueId(NONE);
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      {isToday ? (
        <form action={formAction} data-tour="today-add" className="grid gap-3 rounded-lg border bg-card p-4">
          <input type="hidden" name="workspaceId" value={workspaceId} />
          <div>
            <Label htmlFor="daily-new-title">Add a task</Label>
            <Input
              id="daily-new-title"
              name="title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={200}
              required
              placeholder="Something for today"
              className="mt-1"
              autoComplete="off"
            />
          </div>
          <IssueLinkControl
            workspaceId={workspaceId}
            recent={recentIssues}
            pinned={null}
            value={issueId}
            onValueChange={setIssueId}
            id="daily-new-issue"
          />
          {state.error ? <p className="text-sm text-destructive">{state.error}</p> : null}
          {state.notice && !state.error ? <p className="text-sm text-muted">Added to today.</p> : null}
          <div>
            <Button type="submit" disabled={pending}>
              <Plus className="size-4" aria-hidden="true" />
              {pending ? "Adding…" : "Add task"}
            </Button>
          </div>
        </form>
      ) : (
        <p className="text-sm text-muted">
          Unfinished tasks have rolled forward. This day keeps what you finished or dropped.
        </p>
      )}

      <section data-tour="today-list" className="min-h-0 flex-1">
        {tasks.length === 0 ? (
          <div className="rounded-lg border border-dashed bg-card px-4 py-10 text-center">
            <p className="text-sm text-muted">
              {isToday ? "Nothing on your list yet." : "Nothing was finished or dropped on this day."}
            </p>
          </div>
        ) : (
          <ul className="space-y-2" data-reveal-items="">
            {tasks.map((task) => (
              <DailyTaskRow key={task.id} task={task} workspaceId={workspaceId} recentIssues={recentIssues} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
