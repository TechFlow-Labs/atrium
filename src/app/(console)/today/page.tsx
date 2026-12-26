import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { DailyTasksBoard } from "@/components/daily-tasks-board";
import { ScreenLoader } from "@/components/screen-loader";
import { Button } from "@/components/ui/button";
import { dailyDayHref, formatDailyDayLabel, shiftCalendarDate } from "@/lib/daily-tasks";
import { getSessionUser } from "@/server/auth/session";
import { workspaceContext } from "@/server/auth/workspace";
import { listDailyTasks } from "@/server/daily-tasks/service";

export const instant = false;

type TodaySearchParams = {
  day?: string;
};

export default function TodayPage({
  searchParams,
}: {
  searchParams: Promise<TodaySearchParams>;
}) {
  return (
    <Suspense fallback={<ScreenLoader />}>
      <TodayContent searchParams={searchParams} />
    </Suspense>
  );
}

async function TodayContent({
  searchParams,
}: {
  searchParams: Promise<TodaySearchParams>;
}) {
  await connection();
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const { current } = await workspaceContext(user.id);
  const params = await searchParams;
  const board = await listDailyTasks(user.id, current.id, params.day);
  const isToday = board.day === board.today;
  const previous = shiftCalendarDate(board.day, -1);
  const next = shiftCalendarDate(board.day, 1);
  const openCount = board.tasks.filter((task) => task.status === "open").length;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0 max-w-2xl">
          <h1 className="text-4xl">Today</h1>
          <p className="mt-2 text-sm text-muted">
            Private to you in {current.name}. Unfinished tasks roll to the next day. Finished and dropped tasks stay
            on the day you closed them. An optional issue link does not add the task to that issue.
          </p>
        </div>
        {isToday ? (
          <p className="text-sm text-muted">
            {openCount === 1 ? "1 open" : `${openCount} open`}
          </p>
        ) : null}
      </div>

      <div data-tour="today-day" className="flex flex-wrap items-center gap-2">
        <Button asChild variant="outline" size="icon">
          <Link href={dailyDayHref(previous, board.today)} aria-label="Previous day">
            <ChevronLeft className="size-4" aria-hidden="true" />
          </Link>
        </Button>
        <p className="min-w-48 text-sm font-medium">{formatDailyDayLabel(board.day)}</p>
        {isToday ? (
          <Button type="button" variant="outline" size="icon" disabled aria-label="Next day">
            <ChevronRight className="size-4" aria-hidden="true" />
          </Button>
        ) : (
          <Button asChild variant="outline" size="icon">
            <Link href={dailyDayHref(next > board.today ? board.today : next, board.today)} aria-label="Next day">
              <ChevronRight className="size-4" aria-hidden="true" />
            </Link>
          </Button>
        )}
        {isToday ? null : (
          <Button asChild variant="outline" size="sm">
            <Link href="/today">Today</Link>
          </Button>
        )}
        <span className="text-xs text-muted">{board.timeZone}</span>
      </div>

      <DailyTasksBoard
        workspaceId={current.id}
        tasks={board.tasks}
        recentIssues={board.recentIssues}
        isToday={isToday}
      />
    </div>
  );
}
