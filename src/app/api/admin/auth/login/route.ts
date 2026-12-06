import { NextResponse } from "next/server";
import { loginPlatformAdminWithPassword } from "@/lib/admin-auth";
import { adminRedirectUrl } from "@/lib/redirect-url";
import { adminOrigin, isReleaseHost } from "@/lib/release-access";

export async function POST(request: Request) {
  if (adminOrigin() && !isReleaseHost(request.headers)) {
    return new NextResponse("请从管理入口登录", { status: 403 });
  }
  const form = await request.formData();
  const username = String(form.get("username") ?? "");
  const password = String(form.get("password") ?? "");

  const admin = await loginPlatformAdminWithPassword(username, password);
  if (!admin) {
    return NextResponse.redirect(
      adminRedirectUrl(request, "/admin/login?error=1"),
      303,
    );
  }

  return NextResponse.redirect(adminRedirectUrl(request, "/admin"), 303);
}
