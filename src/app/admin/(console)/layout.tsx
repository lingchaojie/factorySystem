import { AdminShell } from "@/components/admin-shell";
import { requirePlatformAdmin } from "@/lib/admin-auth";
import { adminOrigin, canManageReleases } from "@/lib/release-access";

export default async function AdminConsoleLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const admin = await requirePlatformAdmin();

  return (
    <AdminShell
      adminDisplayName={admin.displayName}
      showReleases={Boolean(adminOrigin()) && canManageReleases(admin.username)}
    >
      {children}
    </AdminShell>
  );
}
