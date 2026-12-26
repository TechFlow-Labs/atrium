import { permanentRedirect } from "next/navigation";

/** Legacy deep links under /tasks resolve to the issue detail route. */
export default async function TaskDetailRedirectPage({
  params,
  searchParams,
}: {
  params: Promise<{ taskId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { taskId } = await params;
  const queryParams = await searchParams;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(queryParams)) {
    if (typeof value === "string") query.set(key, value);
    else if (Array.isArray(value)) for (const item of value) query.append(key, item);
  }
  const suffix = query.toString();
  permanentRedirect(suffix ? `/issues/${taskId}?${suffix}` : `/issues/${taskId}`);
}
