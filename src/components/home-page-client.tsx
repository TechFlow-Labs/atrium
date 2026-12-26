"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowRight, Boxes } from "lucide-react";
import { loadHomeFeedAction, type ActionState } from "@/app/actions";
import { HomeActionsMenu } from "@/components/home-actions-menu";
import { HomeNoProjects } from "@/components/home-no-projects";
import { HomeSourceFilter, homeHref } from "@/components/home-source-filter";
import { ProviderIcon } from "@/components/provider-icon";
import { WorkspaceIconBadge } from "@/components/workspace-icon-picker";
import { Badge } from "@/components/ui/badge";
import { softReplaceUrl } from "@/lib/soft-nav";
import { cn, formatWhen } from "@/lib/utils";

export type HomeFeedPanel = {
  source: string;
  sources: Array<{ provider: string; display_name: string }>;
  weekEnd: string;
  stats: {
    open: number;
    inProgress: number;
    blocked: number;
    attention: number;
    dueSoon: number;
    doneWeek: number;
    projects: number;
    integrations: number;
  };
  health: Array<{ stale?: boolean; last_error?: string | null }>;
  priorities: Array<{
    id: string | number;
    title: string;
    priority: string;
    project_name: string;
    provider: string | null;
  }>;
  dueSoon: Array<{
    id: string | number;
    title: string;
    due_at: string | Date | null;
    project_name: string;
    provider: string | null;
  }>;
  blocked: Array<{
    id: string | number;
    title: string;
    project_name: string;
    provider: string | null;
  }>;
  products: Array<{
    id: string;
    name: string;
    projects: number;
    open: number;
    inProgress: number;
    doneWeek: number;
    children: Array<{
      id: string;
      name: string;
      projects: number;
      open: number;
      inProgress: number;
      doneWeek: number;
    }>;
  }>;
};

type NoProjectsProps = {
  canManage: boolean;
  integrations: Array<{
    id: string;
    provider: string;
    status: string;
    display_name: string;
    hasCredential: boolean;
  }>;
  providers: string[];
  oauth: Record<string, boolean>;
  githubApp?: boolean;
  callbackBase: string;
  createAction: (state: ActionState, formData: FormData) => Promise<ActionState>;
};

function toHomeFeedPanel(feed: {
  source: string;
  sources: Array<{ provider: string; display_name: string }>;
  weekEnd: string;
  stats: HomeFeedPanel["stats"];
  health: Array<{ stale?: boolean; last_error?: string | null }>;
  priorities: Array<Record<string, unknown>>;
  dueSoon: Array<Record<string, unknown>>;
  blocked: Array<Record<string, unknown>>;
  products?: HomeFeedPanel["products"];
}): HomeFeedPanel {
  return {
    source: feed.source,
    sources: [...feed.sources],
    weekEnd: feed.weekEnd,
    stats: feed.stats,
    health: feed.health.map((row) => ({
      stale: Boolean(row.stale),
      last_error: row.last_error ?? null,
    })),
    priorities: feed.priorities.map((task) => ({
      id: task.id as string | number,
      title: String(task.title),
      priority: String(task.priority),
      project_name: String(task.project_name),
      provider: (task.provider as string | null) ?? null,
    })),
    dueSoon: feed.dueSoon.map((task) => ({
      id: task.id as string | number,
      title: String(task.title),
      due_at: (task.due_at as string | Date | null) ?? null,
      project_name: String(task.project_name),
      provider: (task.provider as string | null) ?? null,
    })),
    blocked: feed.blocked.map((task) => ({
      id: task.id as string | number,
      title: String(task.title),
      project_name: String(task.project_name),
      provider: (task.provider as string | null) ?? null,
    })),
    products: feed.products ?? [],
  };
}

export function HomePageClient({
  workspaceId,
  workspaceName,
  workspaceKind,
  workspaceIcon,
  initialFeed,
  noProjects,
}: {
  workspaceId: string;
  workspaceName: string;
  workspaceKind: string;
  workspaceIcon: string | null;
  initialFeed: HomeFeedPanel;
  noProjects: NoProjectsProps | null;
}) {
  const [source, setSource] = useState(initialFeed.source);
  const [feed, setFeed] = useState(initialFeed);
  const [pending, setPending] = useState(false);
  const requestId = useRef(0);

  useEffect(() => {
    setSource(initialFeed.source);
    setFeed(initialFeed);
  }, [initialFeed]);

  const sourceQuery = source ? `&source=${encodeURIComponent(source)}` : "";
  const dueBefore = feed.weekEnd;
  const staleCount = feed.health.filter((row) => row.stale || row.last_error).length;
  const attentionHref = `/issues?priority=attention${sourceQuery}`;
  const dueSoonHref = `/issues?dueBefore=${encodeURIComponent(String(dueBefore))}${sourceQuery}`;
  const blockedHref = `/issues?status=blocked${sourceQuery}`;
  const openHref = `/issues?status=open${sourceQuery}`;
  const inProgressHref = `/issues?status=in_progress${sourceQuery}`;
  const doneHref = `/issues?status=done${sourceQuery}`;
  const projectsHref = "/projects";
  const showNoProjects = feed.stats.projects === 0;

  function changeSource(next: string) {
    if (next === source) return;
    setSource(next);
    softReplaceUrl(homeHref(next || undefined));
    const id = ++requestId.current;
    setPending(true);
    void loadHomeFeedAction(workspaceId, next || undefined).then((result) => {
      if (id !== requestId.current) return;
      setPending(false);
      if ("error" in result) return;
      const nextFeed = toHomeFeedPanel(result.feed);
      setFeed(nextFeed);
      setSource(nextFeed.source);
    });
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-[0.18em] text-muted">{workspaceKind}</p>
          <div className="mt-1 flex items-center gap-3">
            <WorkspaceIconBadge icon={workspaceIcon} kind={workspaceKind} className="size-11 text-xl" />
            <h1 className="text-4xl">{workspaceName}</h1>
          </div>
          <p className="mt-2 max-w-2xl text-sm text-muted">
            Workspace dashboard — issue counts, product portfolio, schedule, and sync.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <HomeActionsMenu
            items={[
              {
                href: `/issues${source ? `?source=${encodeURIComponent(source)}` : ""}`,
                label: "All issues",
                icon: "ListTodo",
              },
              {
                href: `/issues?view=board${sourceQuery}`,
                label: "Board",
                icon: "Columns3",
              },
              { href: "/schedule", label: "Schedule", icon: "CalendarRange" },
              { href: "/products", label: "Products", icon: "FolderKanban" },
              { href: projectsHref, label: "Projects", icon: "FolderKanban" },
              { href: "/integrations", label: "Integrations", icon: "Plug" },
              { href: "/sync", label: "Sync", icon: "RefreshCw" },
            ]}
          />
          <div className="flex items-center" data-tour="source-filter">
            <HomeSourceFilter source={source} sources={feed.sources} onChange={changeSource} />
          </div>
        </div>
      </div>

      <div
        data-home-body=""
        className={cn("space-y-8 transition-opacity duration-150", pending && "opacity-70")}
        aria-busy={pending}
      >
        <section data-tour="home-stats" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard
            href={attentionHref}
            label="Needs attention"
            value={feed.stats.attention}
            hint="Urgent and high priority"
          />
          <StatCard
            href={dueSoonHref}
            label="Due this week"
            value={feed.stats.dueSoon}
            hint="Open work with a deadline"
          />
          <StatCard
            href={blockedHref}
            label="Blocked"
            value={feed.stats.blocked}
            hint="Waiting on a dependency"
          />
          <StatCard
            href={doneHref}
            label="Done this week"
            value={feed.stats.doneWeek}
            hint="Closed in the last seven days"
          />
          <StatCard href={openHref} label="Open" value={feed.stats.open} hint="Not started yet" />
          <StatCard
            href={inProgressHref}
            label="In progress"
            value={feed.stats.inProgress}
            hint="Actively being worked"
          />
          <StatCard href={projectsHref} label="Projects" value={feed.stats.projects} hint="Active in this workspace" />
          <StatCard
            href={staleCount ? "/sync" : "/integrations"}
            label="Integrations"
            value={feed.stats.integrations}
            hint={staleCount ? `${staleCount} need attention` : "Connected providers"}
            warn={staleCount > 0}
          />
        </section>

        {feed.products.length > 0 ? (
          <section className="space-y-3" data-tour="home-products">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <h2 className="text-2xl">Products</h2>
                <p className="mt-1 text-sm text-muted">
                  Open work rolled up by product, including subproducts.
                </p>
              </div>
              <Link href="/products" className="inline-flex items-center gap-1 text-sm font-medium hover:underline">
                View all
                <ArrowRight className="size-3.5" aria-hidden="true" />
              </Link>
            </div>
            <ul className="grid gap-3 lg:grid-cols-2">
              {feed.products.map((product) => (
                <li key={product.id}>
                  <ProductSummaryCard product={product} sourceQuery={sourceQuery} />
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <section data-tour="home-panels" className="mb-8 grid gap-4 md:grid-cols-3 md:items-start">
          <Panel
            title="Needs attention"
            href={attentionHref}
            empty="Nothing urgent is open."
            count={feed.stats.attention}
          >
            {feed.priorities.map((task) => (
              <TaskLine
                key={String(task.id)}
                href={`/issues/${String(task.id)}`}
                title={task.title}
                provider={task.provider}
                tags={[
                  { label: task.priority.replace("_", " "), tone: task.priority },
                  { label: task.project_name, tone: "project" },
                ]}
              />
            ))}
          </Panel>
          <Panel
            title="Due this week"
            href={dueSoonHref}
            secondaryHref="/schedule"
            secondaryLabel="Schedule"
            empty="No deadlines in the next seven days."
            count={feed.stats.dueSoon}
          >
            {feed.dueSoon.map((task) => (
              <TaskLine
                key={String(task.id)}
                href={`/issues/${String(task.id)}`}
                title={task.title}
                provider={task.provider}
                tags={[
                  { label: formatWhen(task.due_at as Date | string), tone: "due" },
                  { label: task.project_name, tone: "project" },
                ]}
              />
            ))}
          </Panel>
          <Panel
            title="Blocked"
            href={blockedHref}
            empty="No blocked issues."
            count={feed.stats.blocked}
          >
            {feed.blocked.map((task) => (
              <TaskLine
                key={String(task.id)}
                href={`/issues/${String(task.id)}`}
                title={task.title}
                provider={task.provider}
                tags={[
                  { label: "blocked", tone: "blocked" },
                  { label: task.project_name, tone: "project" },
                ]}
              />
            ))}
          </Panel>
        </section>

        {showNoProjects && noProjects ? (
          <HomeNoProjects
            workspaceId={workspaceId}
            canManage={noProjects.canManage}
            integrations={noProjects.integrations}
            providers={noProjects.providers}
            oauth={noProjects.oauth}
            githubApp={noProjects.githubApp}
            callbackBase={noProjects.callbackBase}
            createAction={noProjects.createAction}
          />
        ) : null}
      </div>
    </div>
  );
}

function ProductSummaryCard({
  product,
  sourceQuery,
}: {
  product: HomeFeedPanel["products"][number];
  sourceQuery: string;
}) {
  const active = product.open + product.inProgress;
  return (
    <div className="rounded-xl border bg-card p-4">
      <div className="flex items-start justify-between gap-3">
        <Link href={`/products/${product.id}`} className="min-w-0 hover:underline">
          <span className="flex items-center gap-2">
            <Boxes className="size-4 shrink-0 text-teal-600 dark:text-teal-400" aria-hidden="true" />
            <span className="text-lg font-medium">{product.name}</span>
          </span>
        </Link>
        <p className="shrink-0 text-xs text-muted">
          {product.projects} {product.projects === 1 ? "project" : "projects"}
        </p>
      </div>
      <dl className="mt-3 grid grid-cols-3 gap-2 text-xs">
        <div>
          <dt className="text-muted">Open</dt>
          <dd className="mt-0.5 text-lg font-medium tabular-nums">
            <Link href={`/issues?product=${encodeURIComponent(product.id)}&status=open${sourceQuery}`} className="hover:underline">
              {product.open}
            </Link>
          </dd>
        </div>
        <div>
          <dt className="text-muted">In progress</dt>
          <dd className="mt-0.5 text-lg font-medium tabular-nums">
            <Link href={`/issues?product=${encodeURIComponent(product.id)}&status=in_progress${sourceQuery}`} className="hover:underline">
              {product.inProgress}
            </Link>
          </dd>
        </div>
        <div>
          <dt className="text-muted">Done this week</dt>
          <dd className="mt-0.5 text-lg font-medium tabular-nums">{product.doneWeek}</dd>
        </div>
      </dl>
      {product.children.length > 0 ? (
        <ul className="mt-3 space-y-1.5 border-t border-border/70 pt-3">
          {product.children.map((child) => (
            <li key={child.id}>
              <Link
                href={`/products/${child.id}`}
                className="flex items-center justify-between gap-3 rounded-md px-2 py-1.5 text-sm transition hover:bg-accent/50"
              >
                <span className="min-w-0 truncate">{child.name}</span>
                <span className="shrink-0 tabular-nums text-xs text-muted">
                  {child.open + child.inProgress} active · {child.projects}{" "}
                  {child.projects === 1 ? "project" : "projects"}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : active === 0 && product.projects === 0 ? (
        <p className="mt-3 text-xs text-muted">No active projects yet.</p>
      ) : null}
    </div>
  );
}

function StatCard({
  href,
  label,
  value,
  hint,
  warn = false,
}: {
  href: string;
  label: string;
  value: number;
  hint: string;
  warn?: boolean;
}) {
  return (
    <Link
      href={href}
      className="group rounded-lg border bg-card p-4 transition hover:border-foreground/20 hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div className="flex items-start justify-between gap-2">
        <p className="text-xs uppercase tracking-[0.14em] text-muted">{label}</p>
        {warn ? <AlertTriangle className="size-3.5 text-rose-600" aria-hidden="true" /> : null}
      </div>
      <p className="mt-2 text-3xl font-medium tabular-nums">{value}</p>
      <p className="mt-1 flex items-center gap-1 text-xs text-muted transition group-hover:text-foreground">
        {hint}
        <ArrowRight className="size-3 opacity-0 transition group-hover:opacity-100" aria-hidden="true" />
      </p>
    </Link>
  );
}

function Panel({
  title,
  href,
  secondaryHref,
  secondaryLabel,
  empty,
  count,
  children,
}: {
  title: string;
  href: string;
  secondaryHref?: string;
  secondaryLabel?: string;
  empty: string;
  count: number;
  children: React.ReactNode;
}) {
  const list = Array.isArray(children) ? children : [children];
  const filled = list.some(Boolean);
  return (
    <section className="rounded-lg border bg-card p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-xl">{title}</h2>
          <p className="text-xs text-muted">{count} total</p>
        </div>
        <div className="flex flex-col items-end gap-1 text-sm">
          <Link href={href} className="inline-flex items-center gap-1 font-medium transition hover:underline">
            View all
            <ArrowRight className="size-3.5" aria-hidden="true" />
          </Link>
          {secondaryHref && secondaryLabel ? (
            <Link href={secondaryHref} className="text-xs text-muted transition hover:text-foreground">
              {secondaryLabel}
            </Link>
          ) : null}
        </div>
      </div>
      {!filled ? <p className="mt-3 text-sm text-muted">{empty}</p> : <div className="mt-3 space-y-3">{children}</div>}
    </section>
  );
}

function TaskLine({
  title,
  tags,
  provider,
  href,
}: {
  title: string;
  tags: Array<{ label: string; tone: string }>;
  provider: string | null;
  href: string;
}) {
  return (
    <Link
      href={href}
      className="block rounded-lg border border-border/80 bg-background px-3 py-2.5 shadow-sm transition hover:border-foreground/20 hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <p className="font-medium leading-snug">{title}</p>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {tags.map((tag) => (
          <Badge key={`${tag.tone}-${tag.label}`} tone={tag.tone}>
            {tag.label}
          </Badge>
        ))}
        <ProviderIcon provider={provider} />
      </div>
    </Link>
  );
}
