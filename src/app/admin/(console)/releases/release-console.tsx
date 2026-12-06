"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { SubmitButton } from "@/components/forms";
import {
  deploymentIsActive,
  deploymentStatusLabels,
  type DeploymentOverview,
} from "@/domain/deployment";
import { formatBusinessDateTime } from "@/lib/business-time";

const endpoint = "/api/admin/releases";

export function ReleaseConsole() {
  const [overview, setOverview] = useState<DeploymentOverview | null>(null);
  const [disconnected, setDisconnected] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [submittedJob, setSubmittedJob] = useState<DeploymentOverview["deployments"][number] | null>(null);
  const latestRefresh = useRef(0);
  const recentJobs = overview?.deployments ?? [];
  const jobs =
    submittedJob && !recentJobs.some(({ id }) => id === submittedJob.id)
      ? [submittedJob, ...recentJobs]
      : recentJobs;
  const active = jobs.find(({ status }) => deploymentIsActive(status));
  const hasActiveJob = Boolean(active);
  const current = overview?.currentRevision;

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const refreshId = ++latestRefresh.current;
    try {
      const response = await fetch(endpoint, { cache: "no-store", signal });
      if (!response.ok) throw new Error("无法读取更新状态");
      const data = await response.json();
      if (signal?.aborted || refreshId !== latestRefresh.current) return;
      setOverview(data);
      setDisconnected(false);
    } catch {
      if (!signal?.aborted && refreshId === latestRefresh.current) setDisconnected(true);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      await refresh(controller.signal);
      if (!controller.signal.aborted) {
        timer = setTimeout(poll, hasActiveJob || disconnected ? 2500 : 10000);
      }
    }
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [refresh, hasActiveJob, disconnected]);

  async function publish(revision: string) {
    setSubmitting(true);
    setError("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => null);
        setError(result?.error ?? "暂时无法提交，请刷新发布记录后再试。");
        return;
      }
      setSubmittedJob(await response.json());
    } catch {
      setError("连接已断开，请等待发布记录刷新后再试。");
    } finally {
      setSubmitting(false);
      void refresh();
    }
  }

  return (
    <>
      <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <p className="text-sm font-medium text-slate-600">当前线上版本</p>
        <p className="mt-1 font-mono text-xl font-semibold" title={current ?? undefined}>
          {current?.slice(0, 8) ?? "—"}
        </p>
        <p role="status" className="mt-3 text-sm text-slate-700">
          {disconnected
            ? "正在重新连接服务器，恢复后会继续显示状态。"
            : active
              ? `${active.releaseRevision.slice(0, 8)} · ${deploymentStatusLabels[active.status]}`
              : overview
                ? "发布时 Web 服务会短暂重启。"
                : "正在读取发布信息…"}
        </p>
        {error ? <p role="alert" className="mt-2 text-sm text-red-700">{error}</p> : null}
      </div>

      <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="font-semibold">可选版本</h2>
        {overview?.releases.length === 0 ? (
          <p className="mt-3 text-sm text-slate-600">还没有可发布的构建。</p>
        ) : null}
        <ul className="mt-3 divide-y divide-slate-100">
          {overview?.releases.map((release) => (
            <li key={release.revision} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div>
                <span className="font-mono text-sm font-semibold">{release.revision.slice(0, 8)}</span>
                <p className="mt-1 text-sm text-slate-600">
                  {formatBusinessDateTime(new Date(release.publishedAt))}
                </p>
              </div>
              {release.revision === current ? (
                <span className="text-sm text-slate-600">当前版本</span>
              ) : release.compatible ? (
                <SubmitButton
                  type="button"
                  disabled={Boolean(active) || submitting || disconnected}
                  onClick={() => void publish(release.revision)}
                >
                  发布此版本
                </SubmitButton>
              ) : (
                <span className="text-sm text-slate-600">需要数据库迁移</span>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="font-semibold">发布记录</h2>
        {overview && jobs.length === 0 ? (
          <p className="mt-3 text-sm text-slate-600">还没有发布记录。</p>
        ) : null}
        <ul className="mt-3 divide-y divide-slate-100">
          {jobs.map((job) => (
            <li key={job.id} className="py-3 text-sm">
              <p className="font-medium">
                <span className="font-mono">{job.releaseRevision.slice(0, 8)}</span>
                {" · "}{deploymentStatusLabels[job.status]}
              </p>
              <p className="mt-1 text-slate-600">
                {job.requestedByName} · {formatBusinessDateTime(new Date(job.createdAt))}
              </p>
              {job.finishedAt ? (
                <p className="mt-1 text-slate-600">
                  完成于 {formatBusinessDateTime(new Date(job.finishedAt))}
                </p>
              ) : null}
              {job.message ? <p className="mt-1 text-slate-700">{job.message}</p> : null}
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
