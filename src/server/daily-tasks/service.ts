import { sql } from "drizzle-orm";
import {
  calendarDateInTimeZone,
  resolveDailyDay,
  type DailyIssueOption,
  type DailyTaskItem,
  type DailyTaskStatus,
} from "@/lib/daily-tasks";
import { writeAudit } from "../audit";
import { currentRole } from "../authz/membership";
import { withUser, type Tx } from "../db/client";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TITLE_LIMIT = 200;

export type DailyTaskDay = {
  timeZone: string;
  today: string;
  day: string;
  tasks: DailyTaskItem[];
  recentIssues: DailyIssueOption[];
};

function errorText(error: unknown): string {
  if (!(error instanceof Error)) return "";
  const cause = error.cause instanceof Error ? errorText(error.cause) : "";
  return `${error.message}\n${cause}`;
}

function rethrowIssueLink(error: unknown): never {
  if (errorText(error).includes("issue is not in this workspace")) {
    throw new Error("Choose an issue in this workspace");
  }
  throw error;
}

function assertUuid(value: string, message: string): string {
  const id = value.trim();
  if (!UUID.test(id)) throw new Error(message);
  return id;
}

function cleanTitle(title: string): string {
  const cleaned = title.replace(/\s+/g, " ").trim();
  if (!cleaned) throw new Error("Write a short task");
  if (cleaned.length > TITLE_LIMIT) throw new Error("Tasks can be up to 200 characters");
  return cleaned;
}

function optionalIssueId(value: string | null | undefined): string | null {
  const id = value?.trim() ?? "";
  if (!id) return null;
  return assertUuid(id, "Choose an issue in this workspace");
}

function asCalendarDate(value: string | Date | null): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function likePattern(query: string): string {
  return `%${query.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

async function readTimeZone(tx: Tx): Promise<string> {
  const rows = await tx.execute<{ timezone: string }>(sql`
    select timezone from user_preferences
    where user_id = current_setting('app.current_user_id', true)
  `);
  const timeZone = rows[0]?.timezone ?? "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return timeZone;
  } catch {
    return "UTC";
  }
}

type TaskRow = {
  id: string;
  title: string;
  status: DailyTaskStatus;
  closed_on: string | Date | null;
  issue_id: string | null;
  issue_title: string | null;
  project_name: string | null;
};

function toItem(row: TaskRow): DailyTaskItem {
  const issue =
    row.issue_id && row.issue_title && row.project_name
      ? { id: row.issue_id, title: row.issue_title, projectName: row.project_name }
      : null;
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    closedOn: asCalendarDate(row.closed_on),
    issue,
  };
}

async function assertMember(tx: Tx, workspaceId: string): Promise<void> {
  await currentRole(tx, assertUuid(workspaceId, "Choose a workspace"));
}

export async function listDailyTasks(
  userId: string,
  workspaceId: string,
  requestedDay?: string | null,
  now = new Date(),
): Promise<DailyTaskDay> {
  return withUser(userId, async (tx) => {
    await assertMember(tx, workspaceId);
    const timeZone = await readTimeZone(tx);
    const today = calendarDateInTimeZone(now, timeZone);
    const day = resolveDailyDay(requestedDay, today);
    const rows = await tx.execute<TaskRow>(sql`
      select
        d.id,
        d.title,
        d.status,
        d.closed_on,
        case when t.id is not null and t.deleted_at is null then t.id else null end as issue_id,
        case when t.id is not null and t.deleted_at is null then t.title else null end as issue_title,
        case
          when t.id is not null and t.deleted_at is null
            then coalesce(nullif(btrim(p.nickname), ''), p.name)
          else null
        end as project_name
      from daily_tasks d
      left join tasks t on t.id = d.task_id
      left join projects p on p.id = t.project_id
      where d.workspace_id = ${workspaceId}::uuid
        and d.user_id = ${userId}
        and (
          (${day}::date = ${today}::date and d.status = 'open')
          or d.closed_on = ${day}::date
        )
      order by
        case d.status when 'open' then 0 when 'done' then 1 else 2 end,
        d.created_at asc
    `);
    const recentIssues = await searchIssues(tx, workspaceId, "");
    return {
      timeZone,
      today,
      day,
      tasks: rows.map(toItem),
      recentIssues,
    };
  });
}

async function searchIssues(tx: Tx, workspaceId: string, query: string): Promise<DailyIssueOption[]> {
  const trimmed = query.trim().slice(0, 80);
  const pattern = trimmed ? likePattern(trimmed) : null;
  const rows = await tx.execute<{
    id: string;
    title: string;
    status: string;
    project_name: string;
  }>(sql`
    select t.id, t.title, t.status,
           coalesce(nullif(btrim(p.nickname), ''), p.name) as project_name
    from tasks t
    join projects p on p.id = t.project_id
    where t.workspace_id = ${workspaceId}::uuid
      and t.deleted_at is null
      and (
        ${pattern}::text is null
        or t.title ilike ${pattern} escape '\\'
        or p.name ilike ${pattern} escape '\\'
        or coalesce(p.nickname, '') ilike ${pattern} escape '\\'
      )
    order by t.updated_at desc
    limit 20
  `);
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    projectName: row.project_name,
    status: row.status,
  }));
}

export async function searchDailyTaskIssues(
  userId: string,
  workspaceId: string,
  query: string,
): Promise<DailyIssueOption[]> {
  return withUser(userId, async (tx) => {
    await assertMember(tx, workspaceId);
    return searchIssues(tx, workspaceId, query);
  });
}

export async function createDailyTask(
  userId: string,
  workspaceId: string,
  input: { title: string; taskId?: string | null },
): Promise<string> {
  const title = cleanTitle(input.title);
  const taskId = optionalIssueId(input.taskId);
  return withUser(userId, async (tx) => {
    await assertMember(tx, workspaceId);
    const rows = await tx.execute<{ id: string }>(sql`
      insert into daily_tasks (user_id, workspace_id, title, task_id, status, closed_on)
      values (
        ${userId},
        ${workspaceId}::uuid,
        ${title},
        ${taskId}::uuid,
        'open',
        null
      )
      returning id
    `).catch(rethrowIssueLink);
    const id = rows[0]?.id;
    if (!id) throw new Error("Could not add the task");
    await writeAudit(tx, {
      workspaceId,
      action: "daily_task.created",
      entityType: "daily_task",
      entityId: id,
    });
    return id;
  });
}

export async function updateDailyTask(
  userId: string,
  workspaceId: string,
  dailyTaskId: string,
  input: { title: string; taskId?: string | null },
): Promise<void> {
  const title = cleanTitle(input.title);
  const taskId = optionalIssueId(input.taskId);
  const id = assertUuid(dailyTaskId, "That task is not on your list");
  await withUser(userId, async (tx) => {
    await assertMember(tx, workspaceId);
    const rows = await tx.execute<{ id: string }>(sql`
      update daily_tasks
      set title = ${title},
          task_id = ${taskId}::uuid
      where id = ${id}::uuid
        and workspace_id = ${workspaceId}::uuid
        and user_id = ${userId}
      returning id
    `).catch(rethrowIssueLink);
    if (!rows[0]) throw new Error("That task is not on your list");
    await writeAudit(tx, {
      workspaceId,
      action: "daily_task.updated",
      entityType: "daily_task",
      entityId: id,
    });
  });
}

async function closeDailyTask(
  userId: string,
  workspaceId: string,
  dailyTaskId: string,
  status: "done" | "dropped",
  now = new Date(),
): Promise<void> {
  const id = assertUuid(dailyTaskId, "That task is not on your list");
  await withUser(userId, async (tx) => {
    await assertMember(tx, workspaceId);
    const timeZone = await readTimeZone(tx);
    const today = calendarDateInTimeZone(now, timeZone);
    const rows = await tx.execute<{ id: string }>(sql`
      update daily_tasks
      set status = ${status},
          closed_on = ${today}::date
      where id = ${id}::uuid
        and workspace_id = ${workspaceId}::uuid
        and user_id = ${userId}
        and status = 'open'
      returning id
    `);
    if (!rows[0]) throw new Error("That task is not on your list");
    await writeAudit(tx, {
      workspaceId,
      action: status === "done" ? "daily_task.finished" : "daily_task.dropped",
      entityType: "daily_task",
      entityId: id,
    });
  });
}

export function finishDailyTask(
  userId: string,
  workspaceId: string,
  dailyTaskId: string,
  now = new Date(),
): Promise<void> {
  return closeDailyTask(userId, workspaceId, dailyTaskId, "done", now);
}

export function dropDailyTask(
  userId: string,
  workspaceId: string,
  dailyTaskId: string,
  now = new Date(),
): Promise<void> {
  return closeDailyTask(userId, workspaceId, dailyTaskId, "dropped", now);
}
