import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { requirePlatformAdmin } from "@/lib/admin-auth";
import { canManageReleases, isReleaseHost } from "@/lib/release-access";
import { ReleaseConsole } from "./release-console";

export default async function ProductionReleasesPage() {
  const admin = await requirePlatformAdmin();
  if (!canManageReleases(admin.username) || !isReleaseHost(await headers())) {
    notFound();
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <h1 className="text-2xl font-semibold">系统更新</h1>
      <ReleaseConsole />
    </div>
  );
}
