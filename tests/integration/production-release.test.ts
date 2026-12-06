import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/admin/releases/route";
import { prisma } from "@/lib/db";

const { sessionMock } = vi.hoisted(() => ({ sessionMock: vi.fn() }));
vi.mock("@/lib/admin-session", () => ({ readPlatformAdminSession: sessionMock }));

const origin = "https://admin.example.test";
const schema = "a".repeat(64);
const revisions: string[] = [];

async function release(schemaSha256 = schema) {
  const revision = randomBytes(20).toString("hex");
  revisions.push(revision);
  await prisma.productionRelease.create({
    data: {
      revision,
      archiveSha256: "b".repeat(64),
      archiveSize: 1000,
      schemaSha256,
      publishedAt: new Date(),
    },
  });
  return revision;
}

function request(revision?: string, options: { origin?: string; protocol?: string } = {}) {
  return new Request(`${origin}/api/admin/releases`, {
    method: revision ? "POST" : "GET",
    headers: {
      host: "admin.example.test",
      "x-forwarded-proto": options.protocol ?? "https",
      origin: options.origin ?? origin,
      "content-type": "application/json",
    },
    body: revision ? JSON.stringify({ revision }) : undefined,
  });
}

describe("production release queue", () => {
  beforeEach(() => {
    vi.stubEnv("FACTORY_ADMIN_ORIGIN", origin);
    vi.stubEnv("FACTORY_RELEASE_ADMINS", "owner");
    vi.stubEnv("FACTORY_RELEASE_SCHEMA_SHA", schema);
    vi.stubEnv("FACTORY_RELEASE_SHA", "0".repeat(40));
    sessionMock.mockResolvedValue({ id: "admin-1", username: "owner", displayName: "运维员" });
  });

  afterEach(async () => {
    await prisma.productionDeployment.deleteMany({
      where: { releaseRevision: { in: revisions } },
    });
    await prisma.productionRelease.deleteMany({
      where: { revision: { in: revisions.splice(0) } },
    });
    vi.unstubAllEnvs();
  });

  it("only queues an eligible release over the configured HTTPS origin", async () => {
    const revision = await release();
    expect((await POST(request(revision, { protocol: "http" }))).status).toBe(403);
    expect((await POST(request(revision, { origin: "https://elsewhere.test" }))).status).toBe(403);
    sessionMock.mockResolvedValueOnce({ id: "admin-2", username: "other" });
    expect((await GET(request())).status).toBe(403);
    expect((await POST(request(await release("c".repeat(64))))).status).toBe(409);
    expect((await POST(request(revision))).status).toBe(202);

    const overview = await (await GET(request())).json();
    expect(overview.deployments[0]).toMatchObject({
      releaseRevision: revision,
      requestedByName: "运维员",
      status: "queued",
    });
    expect(overview.deployments[0]).not.toHaveProperty("previousImage");
  });

  it("records one active deployment even when clicked twice concurrently", async () => {
    const revision = await release();
    const [first, second] = await Promise.all([POST(request(revision)), POST(request(revision))]);
    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    expect((await first.json()).id).toBe((await second.json()).id);
    expect((await POST(request(await release()))).status).toBe(409);
    expect(await prisma.productionDeployment.count({ where: { releaseRevision: revision } })).toBe(1);
  });
});
