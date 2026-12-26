import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { IssueDetailDepthControl, IssueDetailDepthProvider } from "@/components/issue-detail-depth-control";
import { TaskBoard } from "@/components/task-board";
import { TaskList, type TaskListItem } from "@/components/task-list";
import {
  ISSUE_DETAIL_DEPTHS,
  ISSUE_DETAIL_FIELDS,
  issueDescriptionExcerpt,
  issueDetailFields,
  parseIssueDetailDepth,
  type IssueDetailDepth,
  type IssueDetailField,
  type IssueSurface,
} from "@/lib/issue-detail-depth";
import { formatWhen } from "@/lib/utils";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...rest
  }: {
    children?: ReactNode;
    href: string;
  }) => createElement("a", { href, ...rest }, children),
}));

vi.mock("@/app/actions", () => ({
  updateTaskAction: vi.fn(),
  deleteTasksAction: vi.fn(),
  bulkTaskAction: vi.fn(),
  issueDetailDepthAction: vi.fn(),
  loadTasksPanelAction: vi.fn(),
}));

const DESCRIPTION = "Replace the worn stone before the opening.";
const DUE_AT = "2026-03-04T16:30:00.000Z";

const listTask: TaskListItem = {
  id: "task-1",
  syncState: "error",
  provider: "gitlab",
  externalUrl: "https://gitlab.example/issues/12",
  title: "Retile the lobby",
  description: DESCRIPTION,
  status: "blocked",
  priority: "urgent",
  dueAt: DUE_AT,
  projectId: "project-1",
  projectName: "Harbor retrofit",
  codebaseLabel: "lobby-ios",
  assigneeLabel: "Mina Cho",
  issueCategory: "software",
  issueType: "frontend",
};

function fieldsIn(html: string): Set<string> {
  return new Set([...html.matchAll(/data-issue-field="([^"]+)"/g)].map((match) => match[1]));
}

function renderList(depth: IssueDetailDepth): string {
  return renderToStaticMarkup(
    createElement(TaskList, {
      tasks: [listTask],
      canWrite: false,
      workspaceId: "workspace-1",
      depth,
      groupRelated: false,
    }),
  );
}

function renderBoard(depth: IssueDetailDepth): string {
  return renderToStaticMarkup(
    createElement(TaskBoard, {
      workspaceId: "workspace-1",
      depth,
      tasks: [{
        id: listTask.id,
        title: listTask.title,
        description: listTask.description,
        status: listTask.status,
        priority: listTask.priority,
        version: 1,
        due_at: DUE_AT,
        assignee_label: listTask.assigneeLabel,
        provider: listTask.provider,
        project_name: listTask.projectName,
        codebase_label: listTask.codebaseLabel,
        external_url: listTask.externalUrl,
        sync_state: listTask.syncState,
        issue_category: listTask.issueCategory,
        issue_type: listTask.issueType,
      }],
    }),
  );
}

const SURFACE_RENDERERS: Record<IssueSurface, (depth: IssueDetailDepth) => string> = {
  list: renderList,
  board: renderBoard,
};

describe("issue detail depth", () => {
  it("offers exactly three levels and defaults anything else to standard", () => {
    expect([...ISSUE_DETAIL_DEPTHS]).toEqual(["compact", "standard", "full"]);
    expect(parseIssueDetailDepth("compact")).toBe("compact");
    expect(parseIssueDetailDepth("standard")).toBe("standard");
    expect(parseIssueDetailDepth("full")).toBe("full");
    expect(parseIssueDetailDepth(null)).toBe("standard");
    expect(parseIssueDetailDepth("")).toBe("standard");
    expect(parseIssueDetailDepth("verbose")).toBe("standard");
  });

  it("keeps compact to title and status on both surfaces", () => {
    for (const surface of ["board", "list"] as const) {
      expect(issueDetailFields("compact", surface)).toEqual(["title", "status"]);
    }
  });

  it("keeps standard to the fields each surface already emphasizes", () => {
    const board = issueDetailFields("standard", "board");
    const list = issueDetailFields("standard", "list");

    expect(board).toEqual([
      "title",
      "project",
      "codebase",
      "issueKind",
      "priority",
      "provider",
      "externalLink",
    ]);
    expect(list).toEqual(expect.arrayContaining(["priority", "due", "project", "sync", "provider"]));
    expect(list).not.toContain("description");
    expect(board).not.toContain("description");
    expect(board).not.toContain("due");
    expect(board).not.toContain("sync");
    expect(list).not.toContain("externalLink");
  });

  it("shows every loaded detail at full, and the same set on the board and the list", () => {
    const board = [...issueDetailFields("full", "board")].sort();
    const list = [...issueDetailFields("full", "list")].sort();
    expect(board).toEqual(list);
    expect(board).toEqual([...ISSUE_DETAIL_FIELDS].sort());
  });

  it("nests each surface's standard fields inside full, and compact inside full", () => {
    for (const surface of ["board", "list"] as const) {
      const full = new Set(issueDetailFields("full", surface));
      for (const field of issueDetailFields("compact", surface)) expect(full.has(field)).toBe(true);
      for (const field of issueDetailFields("standard", surface)) expect(full.has(field)).toBe(true);
    }
  });

  it("collapses a description into a short excerpt", () => {
    expect(issueDescriptionExcerpt("  line one\n\nline two  ")).toBe("line one line two");
    expect(issueDescriptionExcerpt("   ")).toBe("");
    expect(issueDescriptionExcerpt(null)).toBe("");
    expect(issueDescriptionExcerpt("a".repeat(300)).endsWith("…")).toBe(true);
    expect(issueDescriptionExcerpt("a".repeat(300)).length).toBeLessThanOrEqual(281);
  });

  it("renders the three levels on the list and the board", () => {
    const dueLabel = formatWhen(DUE_AT);

    for (const surface of ["list", "board"] as const) {
      const rendered = Object.fromEntries(
        ISSUE_DETAIL_DEPTHS.map((depth) => [depth, SURFACE_RENDERERS[surface](depth)]),
      ) as Record<IssueDetailDepth, string>;

      for (const depth of ISSUE_DETAIL_DEPTHS) {
        const html = rendered[depth];
        const visible = fieldsIn(html);
        const expected = new Set<IssueDetailField>(issueDetailFields(depth, surface));
        expect(visible, `${surface} ${depth}`).toEqual(expected);
      }

      expect(rendered.compact).toContain("Retile the lobby");
      expect(rendered.compact).not.toContain("Harbor retrofit");
      expect(rendered.compact).not.toContain("urgent");
      expect(rendered.compact).not.toContain(DESCRIPTION);
      expect(rendered.compact).not.toContain(dueLabel);
      expect(rendered.compact).not.toContain("Mina Cho");
      expect(rendered.compact).not.toContain("Sync error");
      expect(rendered.compact).not.toContain("GitLab");
      expect(rendered.compact).not.toContain("lobby-ios");
      expect(rendered.compact).not.toContain("Software");

      expect(rendered.standard).toContain("Harbor retrofit");
      expect(rendered.standard).toContain("urgent");
      expect(rendered.standard).toContain("lobby-ios");
      expect(rendered.standard).toContain("Software");
      expect(rendered.standard).not.toContain(DESCRIPTION);

      expect(rendered.full).toContain(DESCRIPTION);
      expect(rendered.full).toContain("Mina Cho");
      expect(rendered.full).toContain(dueLabel);
      expect(rendered.full).toContain("Sync error");
      expect(rendered.full).toContain("GitLab");
      expect(rendered.full).toContain("Open in GitLab");
    }

    expect(renderList("standard")).toContain("Mina Cho");
    expect(renderBoard("standard")).not.toContain("Mina Cho");
    expect(renderList("standard")).toContain(dueLabel);
    expect(renderBoard("standard")).not.toContain(dueLabel);
  });

  it("renders a three-way control with the saved level pressed", () => {
    const html = renderToStaticMarkup(
      createElement(
        IssueDetailDepthProvider,
        { initial: "full" },
        createElement(IssueDetailDepthControl),
      ),
    );
    expect(html).toContain("Compact");
    expect(html).toContain("Standard");
    expect(html).toContain("Full");
    expect(html).toContain('aria-label="Issue detail depth"');
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(html).toContain("Every detail without opening the issue");
  });
});
