/**
 * How much of an issue the board card and the list row show.
 * Compact is identity. Standard keeps the fields each surface already emphasizes.
 * Full is every detail either surface can show without opening the issue.
 */

export const ISSUE_DETAIL_DEPTHS = ["compact", "standard", "full"] as const;

export type IssueDetailDepth = (typeof ISSUE_DETAIL_DEPTHS)[number];

export type IssueSurface = "board" | "list";

export const ISSUE_DETAIL_FIELDS = [
  "title",
  "status",
  "priority",
  "due",
  "project",
  "codebase",
  "provider",
  "sync",
  "assignee",
  "issueKind",
  "description",
  "externalLink",
] as const;

export type IssueDetailField = (typeof ISSUE_DETAIL_FIELDS)[number];

export const ISSUE_DETAIL_DEPTH_COOKIE = "atrium_issue_detail";

export const ISSUE_DETAIL_DEPTH_LABELS: Record<IssueDetailDepth, string> = {
  compact: "Compact",
  standard: "Standard",
  full: "Full",
};

export const ISSUE_DETAIL_DEPTH_HINTS: Record<IssueDetailDepth, string> = {
  compact: "Title and status",
  standard: "Priority, dates, project, and source, as this view shows them",
  full: "Every detail without opening the issue",
};

/** Identity only: title, status, and nothing else is required to tell issues apart. */
const COMPACT_FIELDS: readonly IssueDetailField[] = ["title", "status"];

/**
 * Fields the board card already emphasizes. Status stays on the column.
 * Dates, assignee, and sync state are not on the card today.
 */
const BOARD_STANDARD_FIELDS: readonly IssueDetailField[] = [
  "title",
  "project",
  "codebase",
  "issueKind",
  "priority",
  "provider",
  "externalLink",
];

/** Fields the list row already emphasizes, including dates and the sync/native source. */
const LIST_STANDARD_FIELDS: readonly IssueDetailField[] = [
  "title",
  "status",
  "project",
  "codebase",
  "issueKind",
  "assignee",
  "priority",
  "due",
  "sync",
  "provider",
];

/** Union of every detail the card or the row can show from the loaded issue. */
const FULL_FIELDS: readonly IssueDetailField[] = [
  "title",
  "status",
  "priority",
  "due",
  "project",
  "codebase",
  "provider",
  "sync",
  "assignee",
  "issueKind",
  "description",
  "externalLink",
];

const STANDARD_FIELDS: Record<IssueSurface, readonly IssueDetailField[]> = {
  board: BOARD_STANDARD_FIELDS,
  list: LIST_STANDARD_FIELDS,
};

export function parseIssueDetailDepth(value: string | null | undefined): IssueDetailDepth {
  if (value === "compact" || value === "standard" || value === "full") return value;
  return "standard";
}

export function issueDetailFields(
  depth: IssueDetailDepth,
  surface: IssueSurface,
): readonly IssueDetailField[] {
  if (depth === "compact") return COMPACT_FIELDS;
  if (depth === "full") return FULL_FIELDS;
  return STANDARD_FIELDS[surface];
}

export function showsIssueDetail(
  depth: IssueDetailDepth,
  surface: IssueSurface,
  field: IssueDetailField,
): boolean {
  return issueDetailFields(depth, surface).includes(field);
}

const DESCRIPTION_EXCERPT_LIMIT = 280;

/** One short plain-text snippet for the full depth. Empty when the issue has no description. */
export function issueDescriptionExcerpt(description: string | null | undefined): string {
  if (!description) return "";
  const plain = description.replace(/\s+/g, " ").trim();
  if (plain.length <= DESCRIPTION_EXCERPT_LIMIT) return plain;
  return `${plain.slice(0, DESCRIPTION_EXCERPT_LIMIT).trimEnd()}…`;
}
