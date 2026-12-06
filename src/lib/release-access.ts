export function adminOrigin() {
  try {
    const url = new URL(process.env.FACTORY_ADMIN_ORIGIN ?? "");
    const localDevelopment =
      process.env.NODE_ENV !== "production" &&
      url.protocol === "http:" &&
      ["localhost", "127.0.0.1"].includes(url.hostname);
    if (url.protocol !== "https:" && !localDevelopment) return null;
    return url;
  } catch {
    return null;
  }
}

export function canManageReleases(username: string) {
  return (process.env.FACTORY_RELEASE_ADMINS ?? "")
    .split(",")
    .some((allowed) => allowed.trim() === username);
}

export function isReleaseHost(headers: Headers) {
  const url = adminOrigin();
  return Boolean(
    url &&
      headers.get("host") === url.host &&
      (headers.get("x-forwarded-proto") ?? "http") === url.protocol.slice(0, -1),
  );
}
