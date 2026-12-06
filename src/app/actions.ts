"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { cookies } from "next/headers";
import { redirect, unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { getAuth } from "@/server/auth/auth";
import { readSmtpConfig } from "@/server/auth/mail";
import { logError } from "@/server/log";
import { getSessionUser } from "@/server/auth/session";
import { workspaceContext } from "@/server/auth/workspace";
import { allowRequest } from "@/server/rate-limit";
import {
  ensurePersonalWorkspace,
  createWorkspace,
  createWorkspaceContext,
  deleteWorkspaceContext,
  inviteMember,
  acceptInvitation,
  listWorkspaces,
  setMemberRole,
  removeMember,
  updateWorkspace,
  updateWorkspaceKind,
} from "@/server/workspaces/service";
import {
  archiveProject,
  createMilestone,
  createNativeProject,
  deleteProject,
  listProjects,
  updateProject,
} from "@/server/projects/service";
import {
  archiveProduct,
  attachProductsAsChildren,
  createProduct,
  deleteProduct,
  groupProducts,
  updateProduct,
} from "@/server/products/service";
import { addProjectFigmaComment } from "@/server/projects/figma-comments";
import { addTaskComment } from "@/server/tasks/comments";
import { addTaskLink, removeTaskLink, searchTasksForLink } from "@/server/tasks/links";
import { loadProductsPanel, type ProductsPanelFilter } from "@/server/products/panel";
import { loadProjectsPanel, type ProjectsPanelFilter } from "@/server/projects/panel";
import { loadTasksPanel, type TasksPanelFilter } from "@/server/tasks/panel";
import { bulkUpdateTasks, createTask, deleteTasks, transferTasks, updateTask } from "@/server/tasks/service";
import { calendarTasks, homeFeed } from "@/server/home/service";
import {
  addFakeRemoteProject,
  beginOAuth,
  connectWithToken,
  createExternalProject,
  disconnectIntegration,
  ensureExternalProjectForTask,
  listGithubBoardsForRepo,
  listGithubProjectsForConnection,
  listIntegrationShareTargets,
  listRemoteProjects,
  resolveConflict,
  retryDead,
  setNativePublishing,
  shareIntegrationToWorkspace,
  syncWorkspaceNow,
  testIntegration,
  updateFieldMappings,
  updateProjectCodebase,
} from "@/server/integrations/service";
import { writeAudit } from "@/server/audit";
import { withUser } from "@/server/db/client";
import { sql } from "drizzle-orm";
import { parseMotionEnabled } from "@/lib/apply-theme";
import { resolveGuide } from "@/lib/screen-guides";
import { saveProfilePreferences, setOnboardingPending } from "@/server/onboarding/service";
import { isOAuthProvider, OAUTH_PROVIDERS } from "@/lib/oauth-providers";
import {
  deleteOAuthApp,
  saveOAuthApp,
  shareOAuthAppToWorkspace,
} from "@/server/integrations/oauth-apps";
import { markGuideSeen } from "@/server/guides/service";
import { parseProjectsLayout, type ProjectsLayout } from "@/lib/projects-layout";
import { parseColorPalette, parseThemeMode } from "@/lib/theme";
import { createWorkspaceAgent, disableWorkspaceAgent } from "@/server/agents/service";
import { createMcpToken, revokeMcpToken } from "@/server/mcp/tokens";
import { createWorkspaceNote } from "@/server/notes/workspace-notes";
import {
  createDailyTask,
  dropDailyTask,
  finishDailyTask,
  searchDailyTaskIssues,
  updateDailyTask,
} from "@/server/daily-tasks/service";
import {
  DEV_MOCKS_COOKIE,
  ensureDevMockData,
  isLocalDev,
  parseDevMocksVisible,
  reseedDevMockData,
} from "@/server/dev/mock-data";

export type ActionState = { error?: string; notice?: string; token?: string; version?: number; noteId?: string };

async function userId(): Promise<string> {
  const user = await getSessionUser();
  if (!user) throw new Error("Sign in to continue");
  return user.id;
}

/**
 * Invalidate console list/detail caches so client navigations (including Back)
 * do not restore stale RSC payloads after a mutation.
 */
function revalidateConsoleData(extra: string[] = []): void {
  revalidatePath("/home");
  revalidatePath("/today");
  revalidatePath("/schedule");
  revalidatePath("/projects", "layout");
  revalidatePath("/products", "layout");
  revalidatePath("/tasks", "layout");
  for (const path of extra) {
    if (path.startsWith("/")) revalidatePath(path);
  }
}

async function clientKey(): Promise<string> {
  const headerStore = await headers();
  return headerStore.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
}

const password = z.string().min(12, "Use at least 12 characters").regex(/[a-zA-Z]/, "Include a letter").regex(/[0-9]/, "Include a number");

export async function registerAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = z.object({
    name: z.string().trim().min(2, "Name must be at least 2 characters").max(80),
    email: z.string().trim().email("Enter a valid email"),
    password,
  }).safeParse({
    name: formData.get("name"),
    email: formData.get("email"),
    password: formData.get("password"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form" };
  if (!(await allowRequest(`auth:${await clientKey()}`, 10, 15 * 60 * 1000))) {
    return { error: "Too many attempts. Wait a few minutes and try again." };
  }
  const rememberMe = formData.get("rememberMe") === "on" || formData.get("rememberMe") === "true";
  let newUserId: string;
  try {
    const signUp = await getAuth().api.signUpEmail({
      body: { ...parsed.data, rememberMe },
      headers: await headers(),
    });
    newUserId = signUp.user.id;
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Could not create the account" };
  }
  // The session cookie is not readable in this request, so use the new id.
  await setOnboardingPending(newUserId, true);
  const user = await getSessionUser();
  if (user) await ensurePersonalWorkspace(user.id, user.name);
  redirect("/onboarding");
}

export async function loginAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const email = String(formData.get("email") ?? "").trim();
  const secret = String(formData.get("password") ?? "");
  const rememberMe = formData.get("rememberMe") === "on" || formData.get("rememberMe") === "true";
  if (!(await allowRequest(`auth:${await clientKey()}`, 10, 15 * 60 * 1000))) {
    return { error: "Too many attempts. Wait a few minutes and try again." };
  }
  try {
    await getAuth().api.signInEmail({
      body: { email, password: secret, rememberMe },
      headers: await headers(),
    });
  } catch {
    return { error: "Email or password is incorrect" };
  }
  const user = await getSessionUser();
  if (user) {
    await ensurePersonalWorkspace(user.id, user.name);
    await withUser(user.id, (tx) => writeAudit(tx, { workspaceId: null, action: "auth.signed_in", entityType: "user", entityId: user.id }));
  }
  redirect("/home");
}

const resetNotice = "If an account exists for that email, a reset link is on its way. It expires in one hour.";

export async function requestPasswordResetAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const email = String(formData.get("email") ?? "").trim();
  if (!z.string().email().safeParse(email).success) return { error: "Enter a valid email" };
  if (!(await allowRequest(`reset:${await clientKey()}`, 5, 15 * 60 * 1000))) {
    return { error: "Too many attempts. Wait a few minutes and try again." };
  }
  if (!readSmtpConfig() && process.env.NODE_ENV === "production") {
    return { error: "Password reset email is not set up on this server." };
  }
  try {
    await getAuth().api.requestPasswordReset({
      body: { email, redirectTo: "/reset-password" },
      headers: await headers(),
    });
  } catch (error) {
    logError("password reset request failed", { error: error instanceof Error ? error.message : "request failed" });
  }
  return { notice: resetNotice };
}

export async function resetPasswordAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const token = String(formData.get("token") ?? "");
  const next = String(formData.get("password") ?? "");
  const confirm = String(formData.get("confirm") ?? "");
  const parsed = password.safeParse(next);
  if (!token) return { error: "This reset link is invalid. Request a new one." };
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the password" };
  if (next !== confirm) return { error: "The passwords do not match" };
  if (!(await allowRequest(`reset-finish:${await clientKey()}`, 10, 15 * 60 * 1000))) {
    return { error: "Too many attempts. Wait a few minutes and try again." };
  }
  try {
    await getAuth().api.resetPassword({
      body: { newPassword: next, token },
      headers: await headers(),
    });
  } catch {
    return { error: "This reset link is invalid or has expired. Request a new one." };
  }
  redirect("/login?reset=1");
}

export async function saveWorkspaceNoteAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const user = await getSessionUser();
    if (!user) return { error: "Sign in to continue" };
    const { current } = await workspaceContext(user.id);
    const noteId = await createWorkspaceNote(user.id, current.id, {
      title: String(formData.get("title") ?? ""),
      body: String(formData.get("body") ?? ""),
    });
    revalidatePath("/notes");
    return { notice: "Saved to Notes", noteId };
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not save the note" };
  }
}

export async function logoutAction(): Promise<void> {
  await getAuth().api.signOut({ headers: await headers() });
  redirect("/login");
}

export async function switchWorkspaceAction(formData: FormData): Promise<void> {
  const id = String(formData.get("workspaceId") ?? "");
  const returnTo = String(formData.get("returnTo") ?? "").trim();
  const user = await userId();
  const { listWorkspaces } = await import("@/server/workspaces/service");
  const workspaces = await listWorkspaces(user);
  if (!workspaces.some((workspace) => workspace.id === id)) throw new Error("Workspace not found");
  (await cookies()).set("atrium_workspace", id, { httpOnly: true, sameSite: "lax", path: "/", secure: process.env.NODE_ENV === "production" });
  redirect(returnTo.startsWith("/") ? returnTo : "/home");
}

export async function createWorkspaceAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = await createWorkspace(await userId(), {
      name: String(formData.get("name") ?? ""),
      kind: String(formData.get("kind") ?? "work"),
      icon: String(formData.get("icon") ?? ""),
    });
    (await cookies()).set("atrium_workspace", id, { httpOnly: true, sameSite: "lax", path: "/" });
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not create the workspace" };
  }
  redirect("/workspaces");
}

export async function updateWorkspaceAction(formData: FormData): Promise<void> {
  await updateWorkspace(await userId(), String(formData.get("workspaceId")), {
    name: String(formData.get("name") ?? ""),
    kind: String(formData.get("kind") ?? "work"),
    icon: String(formData.get("icon") ?? ""),
  });
  redirect("/workspaces");
}

export async function updateWorkspaceKindAction(formData: FormData): Promise<void> {
  await updateWorkspaceKind(
    await userId(),
    String(formData.get("workspaceId")),
    String(formData.get("kind") ?? "work"),
  );
  revalidatePath("/workspaces");
  revalidatePath("/", "layout");
}

export async function createWorkspaceContextAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    await createWorkspaceContext(await userId(), {
      label: String(formData.get("label") ?? ""),
      icon: String(formData.get("icon") ?? ""),
    });
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Could not create the context" };
  }
  revalidatePath("/workspaces");
  revalidatePath("/", "layout");
  return { notice: "Context added" };
}

export async function deleteWorkspaceContextAction(formData: FormData): Promise<void> {
  await deleteWorkspaceContext(await userId(), String(formData.get("contextId")));
  revalidatePath("/workspaces");
  revalidatePath("/", "layout");
}

export async function inviteAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const result = await inviteMember(await userId(), String(formData.get("workspaceId")), {
      email: String(formData.get("email") ?? ""),
      role: String(formData.get("role") ?? "member") as "admin" | "member" | "viewer",
    });
    return { notice: "Invitation created. Share this link once. It is not stored in readable form.", token: result.token };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Could not invite" };
  }
}

export async function acceptInviteAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const workspaceId = await acceptInvitation(await userId(), String(formData.get("token") ?? ""));
    (await cookies()).set("atrium_workspace", workspaceId, { httpOnly: true, sameSite: "lax", path: "/" });
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Invitation could not be accepted" };
  }
  redirect("/home");
}

export async function roleAction(formData: FormData): Promise<void> {
  await setMemberRole(
    await userId(),
    String(formData.get("workspaceId")),
    String(formData.get("memberId")),
    String(formData.get("role")) as "owner" | "admin" | "member" | "viewer",
  );
  redirect("/workspaces");
}

export async function removeMemberAction(formData: FormData): Promise<void> {
  await removeMember(await userId(), String(formData.get("workspaceId")), String(formData.get("memberId")));
  redirect("/workspaces");
}

export async function createProductAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const parentId = String(formData.get("parentId") ?? "").trim() || null;
    const id = await createProduct(await userId(), String(formData.get("workspaceId")), {
      name: String(formData.get("name") ?? ""),
      description: String(formData.get("description") ?? ""),
      parentId,
    });
    revalidateConsoleData([`/products/${id}`, ...(parentId ? [`/products/${parentId}`] : [])]);
    redirect(`/products/${id}`);
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not create the product" };
  }
}

export async function groupProductsAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const childIds = formData
      .getAll("childIds")
      .map((value) => String(value).trim())
      .filter(Boolean);
    const id = await groupProducts(await userId(), String(formData.get("workspaceId")), {
      name: String(formData.get("name") ?? ""),
      description: String(formData.get("description") ?? ""),
      childIds,
    });
    revalidateConsoleData([`/products/${id}`, ...childIds.map((childId) => `/products/${childId}`)]);
    redirect(`/products/${id}`);
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not group products" };
  }
}

export async function attachProductsAsChildrenAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const parentId = String(formData.get("parentId") ?? "").trim();
  try {
    const childIds = formData
      .getAll("childIds")
      .map((value) => String(value).trim())
      .filter(Boolean);
    await attachProductsAsChildren(await userId(), String(formData.get("workspaceId")), parentId, childIds);
    revalidateConsoleData([`/products/${parentId}`, ...childIds.map((childId) => `/products/${childId}`)]);
    redirect(`/products/${parentId}`);
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not add subproducts" };
  }
}

export async function updateProductAction(formData: FormData): Promise<void> {
  const productId = String(formData.get("productId"));
  await updateProduct(await userId(), String(formData.get("workspaceId")), productId, {
    name: formData.has("name") ? String(formData.get("name") ?? "") : undefined,
    description: formData.has("description") ? String(formData.get("description") ?? "") : undefined,
  });
  revalidateConsoleData([`/products/${productId}`]);
  redirect(`/products/${productId}`);
}

export async function archiveProductAction(formData: FormData): Promise<void> {
  const productId = String(formData.get("productId"));
  await archiveProduct(
    await userId(),
    String(formData.get("workspaceId")),
    productId,
    formData.get("archived") === "true",
  );
  revalidateConsoleData([`/products/${productId}`]);
  redirect("/products");
}

export async function deleteProductAction(formData: FormData): Promise<void> {
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const productId = String(formData.get("productId") ?? "");
  await deleteProduct(await userId(), workspaceId, productId);
  revalidateConsoleData([`/products/${productId}`]);
  redirect("/products");
}

export async function createProjectAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const productId = String(formData.get("productId") ?? "") || null;
  try {
    await createNativeProject(await userId(), String(formData.get("workspaceId")), {
      name: String(formData.get("name") ?? ""),
      description: String(formData.get("description") ?? ""),
      productId,
    });
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not create the project" };
  }
  revalidateConsoleData(productId ? [`/products/${productId}`] : []);
  redirect("/projects");
}

export async function updateProjectAction(formData: FormData): Promise<void> {
  const returnTo = String(formData.get("returnTo") ?? "").trim();
  const projectId = String(formData.get("projectId"));
  const productId = formData.has("productId") ? String(formData.get("productId") ?? "") || null : null;
  await updateProject(await userId(), String(formData.get("workspaceId")), projectId, {
    name: formData.has("name") ? String(formData.get("name") ?? "") : undefined,
    nickname: formData.has("nickname") ? String(formData.get("nickname") ?? "") : undefined,
    description: formData.has("description") ? String(formData.get("description") ?? "") : undefined,
    productId: formData.has("productId") ? String(formData.get("productId") ?? "") || null : undefined,
  });
  revalidateConsoleData([
    `/projects/${projectId}`,
    ...(productId ? [`/products/${productId}`] : []),
    ...(returnTo.startsWith("/") ? [returnTo] : []),
  ]);
  redirect(returnTo || `/projects/${projectId}`);
}

/** Manage-project modal: settings + optional codebase change, with inline errors. */
export async function updateProjectSettingsAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const returnTo = String(formData.get("returnTo") ?? "").trim();
  const workspaceId = String(formData.get("workspaceId"));
  const projectId = String(formData.get("projectId"));
  const productId = formData.has("productId") ? String(formData.get("productId") ?? "") || null : null;
  try {
    const uid = await userId();
    await updateProject(uid, workspaceId, projectId, {
      name: formData.has("name") ? String(formData.get("name") ?? "") : undefined,
      nickname: formData.has("nickname") ? String(formData.get("nickname") ?? "") : undefined,
      description: formData.has("description") ? String(formData.get("description") ?? "") : undefined,
      productId: formData.has("productId") ? String(formData.get("productId") ?? "") || null : undefined,
      figmaFileUrl: formData.has("figmaFileUrl") ? String(formData.get("figmaFileUrl") ?? "") : undefined,
    });
    if (formData.has("providerProjectId")) {
      const providerProjectId = String(formData.get("providerProjectId") ?? "").trim();
      if (providerProjectId) {
        await updateProjectCodebase(uid, workspaceId, projectId, {
          providerProjectId,
          name: String(formData.get("providerProjectName") ?? "") || providerProjectId,
          key: String(formData.get("providerProjectKey") ?? "") || null,
          url: String(formData.get("providerProjectUrl") ?? "") || null,
        });
      }
    }
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not update the project" };
  }
  revalidateConsoleData([
    `/projects/${projectId}`,
    ...(productId ? [`/products/${productId}`] : []),
    ...(returnTo.startsWith("/") ? [returnTo] : []),
  ]);
  redirect(returnTo || `/projects/${projectId}`);
}

export async function archiveProjectAction(formData: FormData): Promise<void> {
  const projectId = String(formData.get("projectId"));
  await archiveProject(
    await userId(),
    String(formData.get("workspaceId")),
    projectId,
    formData.get("archived") === "true",
  );
  revalidateConsoleData([`/projects/${projectId}`]);
  redirect("/projects");
}

export async function deleteProjectAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const projectId = String(formData.get("projectId") ?? "");
  try {
    await deleteProject(await userId(), workspaceId, projectId);
    revalidateConsoleData([`/projects/${projectId}`]);
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not delete the project" };
  }
  redirect("/projects");
}

export async function createMilestoneAction(formData: FormData): Promise<void> {
  const projectId = String(formData.get("projectId"));
  await createMilestone(await userId(), String(formData.get("workspaceId")), projectId, {
    name: String(formData.get("name") ?? ""),
    dueAt: String(formData.get("dueAt") ?? "") || null,
  });
  revalidateConsoleData([`/projects/${projectId}`]);
  redirect(`/projects/${projectId}`);
}

export async function loadTasksPanelAction(
  workspaceId: string,
  filter: TasksPanelFilter = {},
) {
  const user = await getSessionUser();
  if (!user) return { error: "Sign in to continue" } as const;
  const { current } = await workspaceContext(user.id);
  if (current.id !== workspaceId) return { error: "Workspace not found" } as const;
  try {
    return await loadTasksPanel(user.id, workspaceId, current.role, filter);
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not load issues" } as const;
  }
}

export async function loadProjectsPanelAction(
  workspaceId: string,
  filter: ProjectsPanelFilter = {},
) {
  const user = await getSessionUser();
  if (!user) return { error: "Sign in to continue" } as const;
  const { current } = await workspaceContext(user.id);
  if (current.id !== workspaceId) return { error: "Workspace not found" } as const;
  try {
    return await loadProjectsPanel(user.id, workspaceId, filter, Date.now());
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not load projects" } as const;
  }
}

export async function loadProductsPanelAction(
  workspaceId: string,
  filter: ProductsPanelFilter = {},
) {
  const user = await getSessionUser();
  if (!user) return { error: "Sign in to continue" } as const;
  const { current } = await workspaceContext(user.id);
  if (current.id !== workspaceId) return { error: "Workspace not found" } as const;
  try {
    return await loadProductsPanel(user.id, workspaceId, filter, Date.now());
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not load products" } as const;
  }
}

export async function loadHomeFeedAction(workspaceId: string, source?: string) {
  const user = await getSessionUser();
  if (!user) return { error: "Sign in to continue" } as const;
  const { current } = await workspaceContext(user.id);
  if (current.id !== workspaceId) return { error: "Workspace not found" } as const;
  try {
    const feed = await homeFeed(user.id, workspaceId, Date.now(), source);
    return { feed, role: current.role } as const;
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not load home" } as const;
  }
}

export async function loadSchedulePanelAction(
  workspaceId: string,
  input: { month?: string; view?: string } = {},
) {
  const user = await getSessionUser();
  if (!user) return { error: "Sign in to continue" } as const;
  const { current } = await workspaceContext(user.id);
  if (current.id !== workspaceId) return { error: "Workspace not found" } as const;
  try {
    const { parseCalendarView, toMonthKey } = await import("@/lib/calendar-month");
    const view = parseCalendarView(input.view);
    const monthParam = input.month;
    const anchor =
      monthParam && /^\d{4}-\d{2}$/.test(monthParam)
        ? (() => {
            const [year, month] = monthParam.split("-").map(Number);
            return new Date(Date.UTC(year!, (month ?? 1) - 1, 1));
          })()
        : new Date();
    const start = new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth(), 1));
    const end = new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() + 1, 1));
    const monthKey = toMonthKey(start);
    const taskRows = await calendarTasks(user.id, workspaceId, start.toISOString(), end.toISOString());
    return {
      view,
      monthKey,
      startIso: start.toISOString(),
      endIso: end.toISOString(),
      label: new Intl.DateTimeFormat("en", { month: "long", year: "numeric", timeZone: "UTC" }).format(start),
      tasks: taskRows.map((row) => ({
        id: String(row.id),
        title: String(row.title),
        due_at: row.due_at instanceof Date ? row.due_at.toISOString() : String(row.due_at),
        created_at: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
        status: String(row.status),
        priority: String(row.priority),
        provider: (row.provider as string | null) ?? null,
        project_id: String(row.project_id),
        project_name: String(row.project_name),
        project_nickname: (row.project_nickname as string | null) ?? null,
      })),
    } as const;
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not load schedule" } as const;
  }
}

export async function createTaskAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const returnTo = String(formData.get("returnTo") ?? "/tasks");
  let projectId = String(formData.get("projectId") ?? "");
  try {
    const uid = await userId();
    const workspaceId = String(formData.get("workspaceId"));
    const destination = String(formData.get("destination") ?? "atrium");
    if (destination === "provider") {
      projectId = await ensureExternalProjectForTask(uid, workspaceId, {
        integrationId: String(formData.get("integrationId") ?? ""),
        providerProjectId: String(formData.get("providerProjectId") ?? ""),
        name: String(formData.get("providerProjectName") ?? ""),
        key: String(formData.get("providerProjectKey") ?? "") || null,
        url: String(formData.get("providerProjectUrl") ?? "") || null,
      });
    }
    if (!projectId) {
      return { error: destination === "provider" ? "Choose a provider project" : "Choose a project" };
    }
    await createTask(uid, workspaceId, {
      projectId,
      title: String(formData.get("title") ?? ""),
      description: String(formData.get("description") ?? ""),
      status: (String(formData.get("status") ?? "open") || "open") as "open",
      priority: (String(formData.get("priority") ?? "medium") || "medium") as "medium",
      dueAt: String(formData.get("dueAt") ?? "") || null,
      assigneeUserId: String(formData.get("assigneeUserId") ?? "") || null,
      issueCategory: String(formData.get("issueCategory") ?? "") || null,
      issueType: String(formData.get("issueType") ?? "") || null,
    });
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not create the task" };
  }
  revalidateConsoleData([
    `/projects/${projectId}`,
    ...(returnTo.startsWith("/") ? [returnTo] : []),
  ]);
  redirect(returnTo);
}

export async function listRemoteProjectsForCreateAction(
  workspaceId: string,
  integrationId: string,
): Promise<{ projects: Array<{ providerId: string; name: string; key: string | null; url: string | null }> } | { error: string }> {
  try {
    const projects = await listRemoteProjects(await userId(), workspaceId, integrationId);
    return {
      projects: projects.map((project) => ({
        providerId: project.providerId,
        name: project.name,
        key: project.key,
        url: project.url,
      })),
    };
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not load provider projects" };
  }
}

export async function listGithubBoardsForCreateAction(
  workspaceId: string,
  integrationId: string,
  providerProjectId: string,
): Promise<{ boards: Array<{ id: string; title: string; number: number; url: string }> } | { error: string }> {
  try {
    const boards = await listGithubBoardsForRepo(
      await userId(),
      workspaceId,
      integrationId,
      providerProjectId,
    );
    return { boards };
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not load GitHub Project boards" };
  }
}

export async function updateTaskAction(formData: FormData): Promise<void> {
  const taskId = String(formData.get("taskId"));
  await updateTask(await userId(), String(formData.get("workspaceId")), taskId, {
    version: Number(formData.get("version")),
    title: formData.has("title") ? String(formData.get("title")) : undefined,
    description: formData.has("description") ? String(formData.get("description")) : undefined,
    status: formData.get("status") ? (String(formData.get("status")) as "open") : undefined,
    priority: formData.get("priority") ? (String(formData.get("priority")) as "medium") : undefined,
    dueAt: formData.has("dueAt") ? String(formData.get("dueAt") ?? "") || null : undefined,
    assigneeUserId: formData.has("assigneeUserId") ? String(formData.get("assigneeUserId") ?? "") || null : undefined,
  });
  const returnTo = String(formData.get("returnTo") ?? "/tasks");
  revalidateConsoleData([
    `/tasks/${taskId}`,
    ...(returnTo.startsWith("/") ? [returnTo] : []),
  ]);
  if (String(formData.get("silent") ?? "") === "1") {
    return;
  }
  redirect(returnTo);
}

export async function updateTaskDetailAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const taskId = String(formData.get("taskId") ?? "");
  const version = Number(formData.get("version"));
  const returnTo = String(formData.get("returnTo") ?? `/tasks/${taskId}`);
  try {
    await updateTask(await userId(), String(formData.get("workspaceId")), taskId, {
      version,
      title: formData.has("title") ? String(formData.get("title")) : undefined,
      description: formData.has("description") ? String(formData.get("description")) : undefined,
      status: formData.get("status") ? (String(formData.get("status")) as "open") : undefined,
      priority: formData.get("priority") ? (String(formData.get("priority")) as "medium") : undefined,
      dueAt: formData.has("dueAt") ? String(formData.get("dueAt") ?? "") || null : undefined,
      assigneeUserId: formData.has("assigneeUserId") ? String(formData.get("assigneeUserId") ?? "") || null : undefined,
      issueCategory: formData.has("issueCategory") ? String(formData.get("issueCategory") ?? "") || null : undefined,
      issueType: formData.has("issueType") ? String(formData.get("issueType") ?? "") || null : undefined,
    });
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not update the task" };
  }
  revalidateConsoleData([
    `/tasks/${taskId}`,
    ...(returnTo.startsWith("/") ? [returnTo] : []),
  ]);
  const silent = String(formData.get("silent") ?? "") === "1";
  if (silent) {
    return { notice: "Saved", version: version + 1 };
  }
  redirect(returnTo);
}

export async function setTaskIssueKindAction(input: {
  workspaceId: string;
  taskId: string;
  version: number;
  issueCategory: string;
  issueType: string;
}): Promise<{ notice: string; version: number } | { error: string }> {
  try {
    await updateTask(await userId(), input.workspaceId, input.taskId, {
      version: input.version,
      issueCategory: input.issueCategory.trim() || null,
      issueType: input.issueType.trim() || null,
    });
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not set the issue kind" };
  }
  revalidateConsoleData([`/tasks/${input.taskId}`, "/tasks"]);
  return { notice: "Saved", version: input.version + 1 };
}

export async function addTaskCommentAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const taskId = String(formData.get("taskId") ?? "");
  const returnTo = String(formData.get("returnTo") ?? `/tasks/${taskId}`);
  try {
    await addTaskComment(await userId(), taskId, String(formData.get("body") ?? ""));
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not add the comment" };
  }
  revalidateConsoleData([`/tasks/${taskId}`, ...(returnTo.startsWith("/") ? [returnTo] : [])]);
  redirect(returnTo);
}

export async function addFigmaCommentAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const projectId = String(formData.get("projectId") ?? "");
  const returnTo = String(formData.get("returnTo") ?? `/projects/${projectId}`);
  try {
    await addProjectFigmaComment(await userId(), workspaceId, projectId, {
      body: String(formData.get("body") ?? ""),
      parentCommentId: String(formData.get("parentCommentId") ?? "") || null,
    });
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not add the Figma comment" };
  }
  revalidateConsoleData([`/projects/${projectId}`, ...(returnTo.startsWith("/") ? [returnTo] : [])]);
  redirect(returnTo);
}

export async function addTaskLinkAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const taskId = String(formData.get("taskId") ?? "");
  const relatedId = String(formData.get("toTaskId") ?? "");
  const returnTo = String(formData.get("returnTo") ?? `/tasks/${taskId}`);
  try {
    await addTaskLink(await userId(), String(formData.get("workspaceId")), {
      fromTaskId: taskId,
      toTaskId: relatedId,
      linkType: String(formData.get("linkType") ?? ""),
    });
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not link the tasks" };
  }
  revalidateConsoleData([
    `/tasks/${taskId}`,
    ...(relatedId ? [`/tasks/${relatedId}`] : []),
    ...(returnTo.startsWith("/") ? [returnTo] : []),
  ]);
  redirect(returnTo);
}

export async function removeTaskLinkAction(formData: FormData): Promise<void> {
  const taskId = String(formData.get("taskId") ?? "");
  const relatedTaskId = String(formData.get("relatedTaskId") ?? "");
  const returnTo = String(formData.get("returnTo") ?? `/tasks/${taskId}`);
  await removeTaskLink(await userId(), String(formData.get("workspaceId")), String(formData.get("linkId")));
  revalidateConsoleData([
    `/tasks/${taskId}`,
    ...(relatedTaskId ? [`/tasks/${relatedTaskId}`] : []),
    ...(returnTo.startsWith("/") ? [returnTo] : []),
  ]);
  redirect(returnTo);
}

export async function searchTasksForLinkAction(
  workspaceId: string,
  excludeTaskId: string,
  query: string,
): Promise<{ tasks: Array<{ id: string; title: string; status: string; priority: string; provider: string | null; projectName: string }> } | { error: string }> {
  try {
    const tasks = await searchTasksForLink(await userId(), workspaceId, { query, excludeTaskId });
    return { tasks };
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not search tasks" };
  }
}

export async function bulkTaskAction(formData: FormData): Promise<void> {
  const ids = formData.getAll("ids").map(String);
  await bulkUpdateTasks(await userId(), String(formData.get("workspaceId")), {
    ids,
    status: formData.get("status") ? (String(formData.get("status")) as "done") : undefined,
    priority: formData.get("priority") ? (String(formData.get("priority")) as "high") : undefined,
  });
  revalidateConsoleData(ids.map((id) => `/tasks/${id}`));
  redirect("/tasks");
}

export async function deleteTasksAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const workspaceId = String(formData.get("workspaceId") ?? "");
  const ids = formData.getAll("ids").map(String).filter(Boolean);
  const alsoRemote = formData.get("alsoRemote") === "on" || formData.get("alsoRemote") === "true";
  const returnTo = String(formData.get("returnTo") ?? "/tasks");
  try {
    await deleteTasks(await userId(), workspaceId, { ids, alsoRemote });
    revalidateConsoleData([
      ...ids.map((id) => `/tasks/${id}`),
      ...(returnTo.startsWith("/") ? [returnTo] : []),
    ]);
    redirect(returnTo.startsWith("/") ? returnTo : "/tasks");
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not delete the tasks" };
  }
}

export async function listTransferDestinationsAction(
  sourceWorkspaceId: string,
): Promise<
  | { workspaces: Array<{ id: string; name: string; kind: string }> }
  | { error: string }
> {
  try {
    const user = await userId();
    const workspaces = await listWorkspaces(user);
    return {
      workspaces: workspaces
        .filter((workspace) => workspace.id !== sourceWorkspaceId && workspace.role !== "viewer")
        .map((workspace) => ({ id: workspace.id, name: workspace.name, kind: workspace.kind })),
    };
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not load workspaces" };
  }
}

export async function listTransferProjectsAction(
  destinationWorkspaceId: string,
): Promise<{ projects: Array<{ id: string; name: string }> } | { error: string }> {
  try {
    const user = await userId();
    const projects = await listProjects(user, destinationWorkspaceId, { status: "active" });
    return {
      projects: projects.map((project) => ({
        id: project.id,
        name: project.nickname?.trim() || project.name,
      })),
    };
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not load projects" };
  }
}

export async function transferTasksAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const sourceWorkspaceId = String(formData.get("workspaceId") ?? "");
  const destinationWorkspaceId = String(formData.get("destinationWorkspaceId") ?? "");
  const destinationProjectId = String(formData.get("destinationProjectId") ?? "");
  const ids = formData.getAll("ids").map(String).filter(Boolean);
  try {
    const result = await transferTasks(await userId(), sourceWorkspaceId, {
      ids,
      destinationWorkspaceId,
      destinationProjectId,
    });
    (await cookies()).set("atrium_workspace", destinationWorkspaceId, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      secure: process.env.NODE_ENV === "production",
    });
    revalidateConsoleData([
      ...ids.map((id) => `/tasks/${id}`),
      ...result.transferred.map((row) => `/tasks/${row.toId}`),
      `/projects/${destinationProjectId}`,
    ]);
    if (result.transferred.length === 1) {
      redirect(`/tasks/${result.transferred[0].toId}`);
    }
    redirect("/tasks");
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not transfer the tasks" };
  }
}

export async function connectTokenAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const provider = String(formData.get("provider"));
  try {
    await connectWithToken(await userId(), String(formData.get("workspaceId")), {
      provider,
      displayName: String(formData.get("displayName") ?? ""),
      accessToken: String(formData.get("accessToken") ?? ""),
      webhookSecret: String(formData.get("webhookSecret") ?? ""),
      cloudId: String(formData.get("cloudId") ?? ""),
      siteUrl: String(formData.get("siteUrl") ?? ""),
    });
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not connect" };
  }
  redirect(provider === "slack" ? "/chats" : provider === "obsidian" ? "/notes" : "/integrations");
}

export async function disconnectAction(formData: FormData): Promise<void> {
  await disconnectIntegration(await userId(), String(formData.get("workspaceId")), String(formData.get("integrationId")));
  redirect("/integrations");
}

export async function testConnectionAction(formData: FormData): Promise<void> {
  await testIntegration(await userId(), String(formData.get("workspaceId")), String(formData.get("integrationId")));
  redirect(`/integrations/${formData.get("integrationId")}`);
}

export async function oauthStartAction(formData: FormData): Promise<void> {
  const provider = String(formData.get("provider"));
  if (!isOAuthProvider(provider)) {
    redirect(`/integrations?error=${encodeURIComponent("OAuth is not supported for this provider")}`);
  }
  try {
    const url = await beginOAuth(await userId(), String(formData.get("workspaceId")), provider);
    redirect(url);
  } catch (error) {
    unstable_rethrow(error);
    const message = error instanceof Error ? error.message : "Could not start OAuth";
    redirect(`/integrations?error=${encodeURIComponent(message)}`);
  }
}

export async function githubAppInstallAction(formData: FormData): Promise<void> {
  try {
    const { beginGithubAppInstall } = await import("@/server/integrations/github-app");
    const url = await beginGithubAppInstall(await userId(), String(formData.get("workspaceId")));
    redirect(url);
  } catch (error) {
    unstable_rethrow(error);
    const message = error instanceof Error ? error.message : "Could not start GitHub App install";
    redirect(`/integrations?error=${encodeURIComponent(message)}`);
  }
}

export async function linkProjectAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  let id: string;
  const productId = String(formData.get("productId") ?? "") || null;
  try {
    id = await createExternalProject(await userId(), String(formData.get("workspaceId")), {
      integrationId: String(formData.get("integrationId")),
      providerProjectId: String(formData.get("providerProjectId")),
      name: String(formData.get("name") ?? ""),
      key: String(formData.get("key") ?? "") || null,
      url: String(formData.get("url") ?? "") || null,
      productId,
      githubProjectNodeId: String(formData.get("githubProjectNodeId") ?? "") || null,
      githubProjectTitle: String(formData.get("githubProjectTitle") ?? "") || null,
      githubProjectUrl: String(formData.get("githubProjectUrl") ?? "") || null,
    });
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not link the project" };
  }
  revalidateConsoleData([
    `/projects/${id}`,
    ...(productId ? [`/products/${productId}`] : []),
  ]);
  redirect(`/projects/${id}`);
}

export async function mappingAction(formData: FormData): Promise<void> {
  const workspaceId = String(formData.get("workspaceId"));
  const projectId = String(formData.get("projectId"));
  const githubProjectNodeId = formData.has("githubProjectNodeId")
    ? String(formData.get("githubProjectNodeId") ?? "").trim()
    : undefined;
  let githubProjectTitle: string | undefined;
  let githubProjectUrl: string | undefined;
  if (githubProjectNodeId !== undefined) {
    if (githubProjectNodeId && githubProjectNodeId !== "none") {
      const boards = await listGithubProjectsForConnection(await userId(), workspaceId, projectId);
      const match = boards.find((board) => board.id === githubProjectNodeId);
      githubProjectTitle = match?.title ?? "";
      githubProjectUrl = match?.url ?? "";
    } else {
      githubProjectTitle = "";
      githubProjectUrl = "";
    }
  }
  const mappings = {
    status: {
      open: String(formData.get("status_open") ?? ""),
      in_progress: String(formData.get("status_in_progress") ?? ""),
      blocked: String(formData.get("status_blocked") ?? ""),
      done: String(formData.get("status_done") ?? ""),
      cancelled: String(formData.get("status_cancelled") ?? ""),
    },
    priority: {
      none: String(formData.get("priority_none") ?? ""),
      low: String(formData.get("priority_low") ?? ""),
      medium: String(formData.get("priority_medium") ?? ""),
      high: String(formData.get("priority_high") ?? ""),
      urgent: String(formData.get("priority_urgent") ?? ""),
    },
    ...(githubProjectNodeId !== undefined
      ? { githubProjectNodeId, githubProjectTitle, githubProjectUrl }
      : {}),
  };
  await updateFieldMappings(await userId(), workspaceId, projectId, mappings);
  revalidateConsoleData([`/projects/${projectId}`]);
  redirect(`/projects/${projectId}`);
}

export async function publishAction(formData: FormData): Promise<void> {
  const projectId = String(formData.get("projectId"));
  await setNativePublishing(
    await userId(),
    String(formData.get("workspaceId")),
    projectId,
    formData.get("enabled") === "true",
  );
  revalidateConsoleData([`/projects/${projectId}`]);
  redirect(`/projects/${projectId}`);
}

export async function fakeProjectAction(formData: FormData): Promise<void> {
  await addFakeRemoteProject(
    await userId(),
    String(formData.get("workspaceId")),
    String(formData.get("integrationId")),
    String(formData.get("name") ?? "Demo project"),
  );
  redirect(`/integrations/${formData.get("integrationId")}`);
}

export async function retryAction(formData: FormData): Promise<void> {
  await retryDead(await userId(), String(formData.get("workspaceId")), formData.get("kind") === "job" ? "job" : "outbox", String(formData.get("id")));
  redirect("/sync");
}

export async function resolveAction(formData: FormData): Promise<void> {
  const resolution = formData.get("resolution") === "keep_remote" ? "keep_remote" : "keep_local";
  await resolveConflict(await userId(), String(formData.get("workspaceId")), String(formData.get("conflictId")), resolution);
  redirect("/sync");
}

export async function syncNowAction(workspaceId: string): Promise<ActionState> {
  try {
    const result = await syncWorkspaceNow(await userId(), workspaceId);
    // Invalidate list/detail caches; the Sync button also calls router.refresh() for the open page.
    revalidateConsoleData(["/sync", "/tasks", "/projects", "/products", "/home", "/schedule"]);
    if (result.synced === 0) {
      return { notice: "Nothing to sync — connect a project first." };
    }
    return {
      notice:
        result.synced === 1
          ? "Sync completed successfully."
          : `Sync completed successfully · ${result.synced} connections.`,
    };
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Sync failed" };
  }
}

export async function settingsAction(formData: FormData): Promise<void> {
  const user = await userId();
  const name = String(formData.get("name") ?? "").trim();
  if (name.length >= 2) {
    await getAuth().api.updateUser({ body: { name }, headers: await headers() });
  }
  const theme = parseThemeMode(String(formData.get("theme") ?? "light"));
  const palette = parseColorPalette(String(formData.get("palette") ?? "grove"));
  const jar = await cookies();
  jar.set("atrium_theme", theme, { path: "/", sameSite: "lax" });
  jar.set("atrium_palette", palette, { path: "/", sameSite: "lax" });
  await withUser(user, async (tx) => {
    await tx.execute(sql`
      insert into user_preferences (user_id, timezone, theme, palette, notify_sync_errors, notify_assignments)
      values (
        current_setting('app.current_user_id', true),
        ${String(formData.get("timezone") ?? "UTC")},
        ${theme},
        ${palette},
        ${formData.get("notifySync") === "on"},
        ${formData.get("notifyAssignments") === "on"}
      )
      on conflict (user_id) do update set
        timezone = excluded.timezone,
        theme = excluded.theme,
        palette = excluded.palette,
        notify_sync_errors = excluded.notify_sync_errors,
        notify_assignments = excluded.notify_assignments,
        updated_at = now()
    `);
  });
  redirect("/settings");
}

export async function motionAction(formData: FormData): Promise<void> {
  const user = await userId();
  const enabled = parseMotionEnabled(String(formData.get("animationsEnabled") ?? "on"));
  (await cookies()).set("atrium_motion", enabled ? "on" : "off", { path: "/", sameSite: "lax" });
  await withUser(user, async (tx) => {
    await tx.execute(sql`
      insert into user_preferences (user_id, timezone, theme, palette, notify_sync_errors, notify_assignments, animations_enabled)
      values (
        current_setting('app.current_user_id', true),
        'UTC',
        'light',
        'grove',
        true,
        true,
        ${enabled}
      )
      on conflict (user_id) do update set
        animations_enabled = excluded.animations_enabled,
        updated_at = now()
    `);
  });
  revalidatePath("/", "layout");
}

export async function providerTileStylesAction(formData: FormData): Promise<void> {
  const user = await userId();
  const enabled = parseMotionEnabled(String(formData.get("providerTileStyles") ?? "on"));
  (await cookies()).set("atrium_provider_tiles", enabled ? "on" : "off", { path: "/", sameSite: "lax" });
  await withUser(user, async (tx) => {
    await tx.execute(sql`
      insert into user_preferences (user_id, timezone, theme, palette, notify_sync_errors, notify_assignments, provider_tile_styles)
      values (
        current_setting('app.current_user_id', true),
        'UTC',
        'light',
        'grove',
        true,
        true,
        ${enabled}
      )
      on conflict (user_id) do update set
        provider_tile_styles = excluded.provider_tile_styles,
        updated_at = now()
    `);
  });
  revalidatePath("/", "layout");
}

export async function groupRelatedTasksAction(formData: FormData): Promise<void> {
  const user = await userId();
  const enabled = parseMotionEnabled(String(formData.get("groupRelatedTasks") ?? "on"));
  (await cookies()).set("atrium_group_related_tasks", enabled ? "on" : "off", { path: "/", sameSite: "lax" });
  await withUser(user, async (tx) => {
    await tx.execute(sql`
      insert into user_preferences (user_id, timezone, theme, palette, notify_sync_errors, notify_assignments, group_related_tasks)
      values (
        current_setting('app.current_user_id', true),
        'UTC',
        'light',
        'grove',
        true,
        true,
        ${enabled}
      )
      on conflict (user_id) do update set
        group_related_tasks = excluded.group_related_tasks,
        updated_at = now()
    `);
  });
  revalidatePath("/tasks");
  revalidatePath("/settings");
}

export async function themeAction(formData: FormData): Promise<void> {
  const user = await userId();
  const theme = parseThemeMode(String(formData.get("theme") ?? "light"));
  (await cookies()).set("atrium_theme", theme, { path: "/", sameSite: "lax" });
  await withUser(user, async (tx) => {
    await tx.execute(sql`
      insert into user_preferences (user_id, timezone, theme, palette, notify_sync_errors, notify_assignments)
      values (
        current_setting('app.current_user_id', true),
        'UTC',
        ${theme},
        'grove',
        true,
        true
      )
      on conflict (user_id) do update set
        theme = excluded.theme,
        updated_at = now()
    `);
  });
  revalidatePath("/", "layout");
}

export async function paletteAction(formData: FormData): Promise<void> {
  const user = await userId();
  const palette = parseColorPalette(String(formData.get("palette") ?? "grove"));
  (await cookies()).set("atrium_palette", palette, { path: "/", sameSite: "lax" });
  await withUser(user, async (tx) => {
    await tx.execute(sql`
      insert into user_preferences (user_id, timezone, theme, palette, notify_sync_errors, notify_assignments)
      values (
        current_setting('app.current_user_id', true),
        'UTC',
        'light',
        ${palette},
        true,
        true
      )
      on conflict (user_id) do update set
        palette = excluded.palette,
        updated_at = now()
    `);
  });
  revalidatePath("/", "layout");
}

export async function passwordAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = password.safeParse(String(formData.get("newPassword") ?? ""));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Choose a stronger password" };
  try {
    await getAuth().api.changePassword({
      body: {
        currentPassword: String(formData.get("currentPassword") ?? ""),
        newPassword: parsed.data,
        revokeOtherSessions: true,
      },
      headers: await headers(),
    });
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Could not change the password" };
  }
  return { notice: "Password updated. Other sessions were signed out." };
}

export async function createMcpTokenAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const id = await userId();
  const key = await clientKey();
  if (!(await allowRequest(`mcp-create:${key}`, 10, 60_000))) {
    return { error: "Too many token requests. Wait a minute and try again." };
  }
  const scopes: string[] = [];
  if (formData.get("scope_read") === "on") scopes.push("read");
  if (formData.get("scope_write") === "on") scopes.push("write");
  const expiresRaw = String(formData.get("expiresInDays") ?? "").trim();
  const expiresInDays = expiresRaw ? Number(expiresRaw) : null;
  try {
    const created = await createMcpToken(id, {
      name: String(formData.get("name") ?? ""),
      workspaceId: String(formData.get("workspaceId") ?? "") || null,
      scopes,
      expiresInDays: Number.isFinite(expiresInDays) ? expiresInDays : null,
    });
    revalidatePath("/integrations");
    return { token: created.token, notice: "MCP token created." };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Could not create MCP token" };
  }
}

export async function revokeMcpTokenAction(formData: FormData): Promise<void> {
  const id = await userId();
  await revokeMcpToken(id, String(formData.get("tokenId") ?? ""));
  revalidatePath("/integrations");
}

export async function createWorkspaceAgentAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const created = await createWorkspaceAgent(await userId(), String(formData.get("workspaceId") ?? ""), {
      name: String(formData.get("name") ?? ""),
      webhookUrl: String(formData.get("webhookUrl") ?? ""),
      webhookSecret: String(formData.get("webhookSecret") ?? ""),
    });
    revalidatePath("/integrations");
    return { token: created.token, notice: "Agent created. Copy the MCP token now. It is shown once." };
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not create the agent" };
  }
}

export async function disableWorkspaceAgentAction(formData: FormData): Promise<void> {
  await disableWorkspaceAgent(
    await userId(),
    String(formData.get("workspaceId") ?? ""),
    String(formData.get("agentId") ?? ""),
  );
  revalidatePath("/integrations");
}

const oauthAppForm = z.object({
  workspaceId: z.string().uuid(),
  provider: z.enum(OAUTH_PROVIDERS, { message: "Unknown provider" }),
});

export async function saveOAuthAppAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const user = await userId();
  const parsed = oauthAppForm
    .extend({
      clientId: z.string().trim().min(1, "Enter the client ID").max(300),
      clientSecret: z.string().trim().max(500),
      siteUrl: z.string().trim().max(300),
    })
    .safeParse({
      workspaceId: formData.get("workspaceId"),
      provider: formData.get("provider"),
      clientId: formData.get("clientId"),
      clientSecret: formData.get("clientSecret") ?? "",
      siteUrl: formData.get("siteUrl") ?? "",
    });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form" };
  try {
    await saveOAuthApp(user, parsed.data.workspaceId, parsed.data);
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not save the OAuth app" };
  }
  revalidatePath("/integrations");
  return { notice: "Saved" };
}

// Saves the workspace's OAuth app, then sends the user to the provider. Used
// by the provider tile when no client ID or secret is configured yet.
export async function connectOAuthAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const user = await userId();
  const parsed = oauthAppForm
    .extend({
      clientId: z.string().trim().min(1, "Enter the client ID").max(300),
      clientSecret: z.string().trim().min(1, "Enter the client secret").max(500),
      siteUrl: z.string().trim().max(300),
    })
    .safeParse({
      workspaceId: formData.get("workspaceId"),
      provider: formData.get("provider"),
      clientId: formData.get("clientId"),
      clientSecret: formData.get("clientSecret") ?? "",
      siteUrl: formData.get("siteUrl") ?? "",
    });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form" };
  let url: string;
  try {
    await saveOAuthApp(user, parsed.data.workspaceId, parsed.data);
    url = await beginOAuth(user, parsed.data.workspaceId, parsed.data.provider);
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not start OAuth" };
  }
  redirect(url);
}

export async function deleteOAuthAppAction(formData: FormData): Promise<void> {
  const user = await userId();
  const parsed = oauthAppForm.parse({
    workspaceId: formData.get("workspaceId"),
    provider: formData.get("provider"),
  });
  await deleteOAuthApp(user, parsed.workspaceId, parsed.provider);
  revalidatePath("/integrations");
}

export async function listIntegrationShareTargetsAction(
  sourceWorkspaceId: string,
): Promise<{ workspaces: Array<{ id: string; name: string; kind: string }> } | { error: string }> {
  try {
    const workspaces = await listIntegrationShareTargets(await userId(), sourceWorkspaceId);
    return { workspaces };
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not load workspaces" };
  }
}

export async function shareIntegrationAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    await shareIntegrationToWorkspace(
      await userId(),
      String(formData.get("workspaceId") ?? ""),
      String(formData.get("integrationId") ?? ""),
      String(formData.get("targetWorkspaceId") ?? ""),
    );
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not share the integration" };
  }
  revalidatePath("/integrations");
  return { notice: "Shared to the other workspace" };
}

export async function shareOAuthAppAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const parsed = oauthAppForm.safeParse({
    workspaceId: formData.get("workspaceId"),
    provider: formData.get("provider"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form" };
  const targetWorkspaceId = String(formData.get("targetWorkspaceId") ?? "");
  try {
    await shareOAuthAppToWorkspace(
      await userId(),
      parsed.data.workspaceId,
      targetWorkspaceId,
      parsed.data.provider,
    );
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not share the OAuth app" };
  }
  revalidatePath("/integrations");
  return { notice: "OAuth app shared" };
}

// Onboarding actions return instead of redirecting, so the wizard can move
// between steps itself.
export async function onboardingProfileAction(formData: FormData): Promise<ActionState> {
  const user = await userId();
  const name = String(formData.get("name") ?? "").trim();
  if (name.length > 0 && name.length < 2) return { error: "Name must be at least 2 characters" };
  const timezone = String(formData.get("timezone") ?? "").trim() || "UTC";
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone });
  } catch {
    return { error: "Enter a valid timezone, such as Europe/Athens or UTC" };
  }
  if (name.length >= 2) {
    await getAuth().api.updateUser({ body: { name }, headers: await headers() });
  }
  await saveProfilePreferences(user, {
    timezone,
    notifySync: formData.get("notifySync") === "on",
    notifyAssignments: formData.get("notifyAssignments") === "on",
  });
  return { notice: "Saved" };
}

export async function onboardingWorkspaceAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = await createWorkspace(await userId(), {
      name: String(formData.get("name") ?? ""),
      kind: "work",
      icon: "",
    });
    (await cookies()).set("atrium_workspace", id, { httpOnly: true, sameSite: "lax", path: "/" });
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not create the workspace" };
  }
  return { notice: "Workspace created" };
}

export async function completeOnboardingAction(): Promise<void> {
  const user = await userId();
  await setOnboardingPending(user, false);
  redirect("/home");
}

export async function markGuideSeenAction(guideId: string, version: number): Promise<void> {
  const user = await userId();
  // Only the current version of a known guide can be recorded.
  const guide = resolveGuide(guideId, version);
  if (!guide) return;
  await markGuideSeen(user, guide.id, guide.version);
}

export async function projectsLayoutAction(layout: ProjectsLayout): Promise<void> {
  const user = await userId();
  const next = parseProjectsLayout(layout);
  const encoded = encodeURIComponent(JSON.stringify(next));
  (await cookies()).set("atrium_projects_layout", encoded, { path: "/", sameSite: "lax", maxAge: 31536000 });
  await withUser(user, async (tx) => {
    await tx.execute(sql`
      insert into user_preferences (user_id, timezone, theme, palette, notify_sync_errors, notify_assignments, projects_layout)
      values (
        current_setting('app.current_user_id', true),
        'UTC',
        'light',
        'grove',
        true,
        true,
        ${JSON.stringify(next)}::jsonb
      )
      on conflict (user_id) do update set
        projects_layout = excluded.projects_layout,
        updated_at = now()
    `);
  });
  revalidatePath("/projects");
}

export async function setDevMocksVisibleAction(formData: FormData): Promise<void> {
  if (!isLocalDev()) throw new Error("Dev tools are only available on localhost");
  const user = await userId();
  const visible = parseDevMocksVisible(String(formData.get("visible") ?? "1"));
  (await cookies()).set(DEV_MOCKS_COOKIE, visible ? "1" : "0", { path: "/", sameSite: "lax" });
  if (visible) {
    const { current } = await workspaceContext(user);
    await ensureDevMockData(user, current.id);
  }
  revalidatePath("/", "layout");
}

export async function searchDailyTaskIssuesAction(
  workspaceId: string,
  query: string,
): Promise<
  | { issues: Array<{ id: string; title: string; projectName: string; status: string }> }
  | { error: string }
> {
  try {
    const issues = await searchDailyTaskIssues(await userId(), workspaceId, query);
    return { issues };
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not search issues" };
  }
}

export async function createDailyTaskAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = await createDailyTask(await userId(), String(formData.get("workspaceId") ?? ""), {
      title: String(formData.get("title") ?? ""),
      taskId: String(formData.get("taskId") ?? ""),
    });
    revalidateConsoleData();
    return { notice: id };
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not add the task" };
  }
}

export async function updateDailyTaskAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = String(formData.get("id") ?? "");
    await updateDailyTask(await userId(), String(formData.get("workspaceId") ?? ""), id, {
      title: String(formData.get("title") ?? ""),
      taskId: String(formData.get("taskId") ?? ""),
    });
    revalidateConsoleData();
    return { notice: id };
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not save the task" };
  }
}

export async function finishDailyTaskAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = String(formData.get("id") ?? "");
    await finishDailyTask(await userId(), String(formData.get("workspaceId") ?? ""), id);
    revalidateConsoleData();
    return { notice: id };
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not finish the task" };
  }
}

export async function dropDailyTaskAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const id = String(formData.get("id") ?? "");
    await dropDailyTask(await userId(), String(formData.get("workspaceId") ?? ""), id);
    revalidateConsoleData();
    return { notice: id };
  } catch (error) {
    unstable_rethrow(error);
    return { error: error instanceof Error ? error.message : "Could not drop the task" };
  }
}

export async function reseedDevMocksAction(): Promise<void> {
  if (!isLocalDev()) throw new Error("Dev tools are only available on localhost");
  const user = await userId();
  (await cookies()).set(DEV_MOCKS_COOKIE, "1", { path: "/", sameSite: "lax" });
  const { current } = await workspaceContext(user);
  await reseedDevMockData(user, current.id);
  revalidatePath("/", "layout");
}
