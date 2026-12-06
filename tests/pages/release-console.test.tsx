import { act, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ReleaseConsole } from "@/app/admin/(console)/releases/release-console";
import type { DeploymentOverview } from "@/domain/deployment";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("keeps the submitted job visible during a restart and then shows its saved rollback result", async () => {
  vi.useFakeTimers();
  const revision = "a".repeat(40);
  const previous = "b".repeat(40);
  const createdAt = "2026-12-06T09:00:00.000Z";
  const job: DeploymentOverview["deployments"][number] = {
    id: "deployment-test",
    releaseRevision: revision,
    requestedByName: "管理员",
    status: "queued",
    message: null,
    createdAt,
    finishedAt: null,
  };
  const overview: DeploymentOverview = {
    currentRevision: previous,
    releases: [{ revision, compatible: true, publishedAt: createdAt }],
    deployments: [],
  };
  let submitted = false;
  let online = true;
  const fetchMock = vi.fn(async (_url, init?: RequestInit) => {
    if (init?.method === "POST") {
      submitted = true;
      online = false;
      return Response.json(job, { status: 202 });
    }
    if (!online) return new Response(null, { status: 502 });
    return Response.json({
      ...overview,
      deployments: submitted
        ? [{ ...job, status: "rolled_back", message: "上一版已恢复。", finishedAt: createdAt }]
        : [],
    });
  });
  vi.stubGlobal("fetch", fetchMock);

  await act(async () => { render(<ReleaseConsole />); });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "发布此版本" }));
  });
  expect(screen.getByRole("status")).toHaveTextContent("重新连接");
  expect(screen.getByText(/· 等待发布/)).toBeVisible();
  expect(screen.getByRole("button", { name: "发布此版本" })).toBeDisabled();
  expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);

  online = true;
  await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
  expect(screen.getByText(/· 已恢复上一版/)).toBeVisible();
  expect(screen.getByText("上一版已恢复。")).toBeVisible();
  expect(screen.getByText(previous.slice(0, 8))).toBeVisible();
});
