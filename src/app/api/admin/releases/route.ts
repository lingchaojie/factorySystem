import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { activeDeploymentStatuses } from "@/domain/deployment";
import { readPlatformAdminSession } from "@/lib/admin-session";
import { prisma } from "@/lib/db";
import { adminOrigin, canManageReleases, isReleaseHost } from "@/lib/release-access";

const deploymentSelect = {
  id: true,
  releaseRevision: true,
  requestedByName: true,
  status: true,
  message: true,
  createdAt: true,
  finishedAt: true,
} satisfies Prisma.ProductionDeploymentSelect;

function errorResponse(error: string, status: number) {
  return NextResponse.json({ error }, { status });
}

async function releaseAdmin(request: Request) {
  if (!isReleaseHost(request.headers)) return null;
  const admin = await readPlatformAdminSession();
  return admin && canManageReleases(admin.username) ? admin : null;
}

export async function GET(request: Request) {
  if (!(await releaseAdmin(request))) return errorResponse("需要发布权限", 403);

  const [releases, deployments] = await Promise.all([
    prisma.productionRelease.findMany({
      orderBy: { publishedAt: "desc" },
      take: 10,
      select: { revision: true, publishedAt: true, schemaSha256: true },
    }),
    prisma.productionDeployment.findMany({
      orderBy: { createdAt: "desc" },
      take: 12,
      select: deploymentSelect,
    }),
  ]);
  return NextResponse.json(
    {
      currentRevision: process.env.FACTORY_RELEASE_SHA || null,
      releases: releases.map(({ revision, publishedAt, schemaSha256 }) => ({
        revision,
        publishedAt,
        compatible: schemaSha256 === process.env.FACTORY_RELEASE_SCHEMA_SHA,
      })),
      deployments,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: Request) {
  const admin = await releaseAdmin(request);
  if (!admin || request.headers.get("origin") !== adminOrigin()?.origin) {
    return errorResponse("需要从管理入口发起发布", 403);
  }

  const body: unknown = await request.json().catch(() => null);
  const revision =
    typeof body === "object" && body !== null && "revision" in body
      ? body.revision
      : null;
  if (typeof revision !== "string" || !/^[a-f0-9]{40}$/.test(revision)) {
    return errorResponse("请选择有效的发布版本", 400);
  }

  const release = await prisma.productionRelease.findUnique({
    where: { revision },
    select: { schemaSha256: true },
  });
  if (!release) return errorResponse("找不到可用的发布版本", 404);
  if (revision === process.env.FACTORY_RELEASE_SHA) {
    return errorResponse("这个版本已在线", 409);
  }
  if (release.schemaSha256 !== process.env.FACTORY_RELEASE_SCHEMA_SHA) {
    return errorResponse("这个版本需要先处理数据库迁移", 409);
  }

  try {
    const job = await prisma.productionDeployment.create({
      data: {
        releaseRevision: revision,
        requestedById: admin.id,
        requestedByName: admin.displayName || admin.username,
      },
      select: deploymentSelect,
    });
    return NextResponse.json(job, { status: 202 });
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") {
      throw error;
    }
    const active = await prisma.productionDeployment.findFirst({
      where: { status: { in: activeDeploymentStatuses } },
      select: deploymentSelect,
    });
    if (active?.releaseRevision === revision) {
      return NextResponse.json(active, { status: 202 });
    }
    return errorResponse("已有发布任务，请稍后刷新", 409);
  }
}
