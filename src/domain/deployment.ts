import type { DeploymentStatus } from "@prisma/client";

export const activeDeploymentStatuses = [
  "queued",
  "preparing",
  "switching",
  "verifying",
  "rolling_back",
] satisfies DeploymentStatus[];

export const deploymentStatusLabels: Record<DeploymentStatus, string> = {
  queued: "等待发布",
  preparing: "下载并校验镜像",
  switching: "正在切换 Web",
  verifying: "检查新版",
  rolling_back: "正在回滚",
  succeeded: "发布成功",
  rolled_back: "已恢复上一版",
  failed: "发布失败",
};

export function deploymentIsActive(status: DeploymentStatus) {
  return activeDeploymentStatuses.some((active) => active === status);
}

export type DeploymentOverview = {
  currentRevision: string | null;
  releases: Array<{
    revision: string;
    compatible: boolean;
    publishedAt: string;
  }>;
  deployments: Array<{
    id: string;
    releaseRevision: string;
    requestedByName: string;
    status: DeploymentStatus;
    message: string | null;
    createdAt: string;
    finishedAt: string | null;
  }>;
};
