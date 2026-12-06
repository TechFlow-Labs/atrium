import { afterAll, beforeEach, describe, expect, it } from "vitest";
import postgres from "postgres";
import { sql } from "drizzle-orm";
import { shiftCalendarDate } from "@/lib/daily-tasks";
import { AuthorizationError } from "@/server/authz/permissions";
import { withUser } from "@/server/db/client";
import {
  createDailyTask,
  dropDailyTask,
  finishDailyTask,
  listDailyTasks,
  updateDailyTask,
} from "@/server/daily-tasks/service";
import { createNativeProject } from "@/server/projects/service";
import { createTask, listTasks } from "@/server/tasks/service";
import { acceptInvitation, createWorkspace, inviteMember } from "@/server/workspaces/service";
import { insertUser, resetDatabase, shutdown } from "../helpers";

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await shutdown();
});

describe("personal daily tasks", () => {
  it("stays private to the owner, rolls open work forward, and leaves project issues alone", async () => {
    const mira = await insertUser("Mira Vell", "mira-daily@example.com");
    const jonas = await insertUser("Jonas Reid", "jonas-daily@example.com");
    const work = await createWorkspace(mira, { name: "Northwind", kind: "work" });
    const projectId = await createNativeProject(mira, work, { name: "Launch board", description: "Shared" });
    const issueId = await createTask(mira, work, {
      projectId,
      title: "Confirm the vendor shortlist",
      priority: "high",
    });
    const before = await listTasks(mira, work, {});

    await expect(listDailyTasks(jonas, work)).rejects.toBeInstanceOf(AuthorizationError);

    const unlinked = await createDailyTask(mira, work, { title: "Sketch the homepage hero" });
    const linked = await createDailyTask(mira, work, {
      title: "Reply on the vendor shortlist",
      taskId: issueId,
    });

    const issues = await listTasks(mira, work, {});
    expect(issues).toHaveLength(before.length);
    expect(issues.map((task) => task.title)).not.toContain("Sketch the homepage hero");
    expect(issues.map((task) => task.title)).not.toContain("Reply on the vendor shortlist");
    expect(issues.find((task) => task.id === issueId)?.title).toBe("Confirm the vendor shortlist");

    const miraToday = await listDailyTasks(mira, work);
    expect(miraToday.tasks.map((task) => task.id)).toEqual([unlinked, linked]);
    expect(miraToday.tasks.find((task) => task.id === linked)?.issue?.id).toBe(issueId);
    expect(miraToday.tasks.find((task) => task.id === unlinked)?.issue).toBeNull();

    await withUser(mira, (tx) =>
      tx.execute(sql`
        update daily_tasks
        set created_at = now() - interval '3 days'
        where id = ${unlinked}::uuid
      `),
    );
    const rolled = await listDailyTasks(mira, work);
    expect(rolled.tasks.some((task) => task.id === unlinked)).toBe(true);
    const createdDay = shiftCalendarDate(rolled.today, -3);
    const backThen = await listDailyTasks(mira, work, createdDay);
    expect(backThen.tasks.some((task) => task.id === unlinked)).toBe(false);

    const invite = await inviteMember(mira, work, { email: "jonas-daily@example.com", role: "member" });
    await acceptInvitation(jonas, invite.token);

    expect((await listDailyTasks(jonas, work)).tasks).toEqual([]);
    await expect(updateDailyTask(jonas, work, unlinked, { title: "Stolen" })).rejects.toThrow(/not on your list/);
    await expect(finishDailyTask(jonas, work, linked)).rejects.toThrow(/not on your list/);
    await expect(dropDailyTask(jonas, work, linked)).rejects.toThrow(/not on your list/);

    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is required");
    const db = postgres(url, { max: 1 });
    try {
      const asJonas = await db.begin(async (tx) => {
        await tx`select set_config('app.current_user_id', ${jonas}, true)`;
        const visible = await tx`select id from daily_tasks`;
        const mutated = await tx`update daily_tasks set title = 'stolen' where id = ${unlinked}::uuid`;
        return { visible, count: mutated.count };
      });
      expect(asJonas.visible).toHaveLength(0);
      expect(asJonas.count).toBe(0);
      await expect(
        db.begin(async (tx) => {
          await tx`select set_config('app.current_user_id', ${jonas}, true)`;
          await tx`
            insert into daily_tasks (user_id, workspace_id, title)
            values (${mira}, ${work}::uuid, 'planted')
          `;
        }),
      ).rejects.toThrow();
    } finally {
      await db.end();
    }

    const own = await createDailyTask(jonas, work, { title: "Jonas keeps this private" });
    expect((await listDailyTasks(mira, work)).tasks.some((task) => task.id === own)).toBe(false);
    expect((await listDailyTasks(jonas, work)).tasks.map((task) => task.title)).toEqual(["Jonas keeps this private"]);

    const other = await createWorkspace(mira, { name: "Harbor", kind: "work" });
    const otherProject = await createNativeProject(mira, other, { name: "Books", description: "Elsewhere" });
    const otherIssue = await createTask(mira, other, { projectId: otherProject, title: "File receipts", priority: "low" });
    await expect(createDailyTask(mira, work, { title: "Wrong workspace", taskId: otherIssue })).rejects.toThrow(
      /Choose an issue in this workspace/,
    );

    await updateDailyTask(mira, work, linked, { title: "Reply on the vendor shortlist", taskId: null });
    const cleared = (await listDailyTasks(mira, work)).tasks.find((task) => task.id === linked);
    expect(cleared?.issue).toBeNull();
    await updateDailyTask(mira, work, linked, { title: "Reply on the vendor shortlist", taskId: issueId });
    expect((await listDailyTasks(mira, work)).tasks.find((task) => task.id === linked)?.issue?.id).toBe(issueId);

    await finishDailyTask(mira, work, unlinked);
    const finishedDay = await listDailyTasks(mira, work);
    const finished = finishedDay.tasks.find((task) => task.id === unlinked);
    expect(finished?.status).toBe("done");
    expect(finished?.closedOn).toBe(finishedDay.today);
    expect((await listDailyTasks(mira, work, shiftCalendarDate(finishedDay.today, -1))).tasks.some((task) => task.id === unlinked)).toBe(
      false,
    );

    await dropDailyTask(mira, work, linked);
    const droppedDay = await listDailyTasks(mira, work);
    const dropped = droppedDay.tasks.find((task) => task.id === linked);
    expect(dropped?.status).toBe("dropped");
    expect(dropped?.closedOn).toBe(droppedDay.today);
    expect((await listTasks(mira, work, {})).find((task) => task.id === issueId)?.title).toBe("Confirm the vendor shortlist");
  });
});
