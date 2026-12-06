import type { MachineStatus } from "@prisma/client";
import Link from "next/link";
import React from "react";
import {
  deleteMachineAction,
  linkMachineAction,
  unlinkMachineAction,
  updateMachineAction,
} from "@/app/actions/machines";
import { createMachineRecordAction } from "@/app/actions/records";
import { CreateEntityDialog } from "@/components/create-entity-dialog";
import {
  NumberInput,
  SelectInput,
  SubmitButton,
  Textarea,
  TextInput,
} from "@/components/forms";
import {
  machineStatusLabels,
  orderStatusLabels,
  StatusBadge,
} from "@/components/status-badge";
import {
  OrderProgressBars,
  summarizeProgressRecords,
} from "@/components/order-progress-bars";
import { UnlinkMachineOrderButton } from "@/components/unlink-machine-order-button";
import {
  formatBusinessDateTime,
  formatDateTimeLocalValue,
} from "@/lib/business-time";
import { requireUser } from "@/lib/auth";
import { getMachine } from "@/server/services/machines";
import { listOrders } from "@/server/services/orders";
import { DeleteMachineButton } from "./delete-machine-button";

function formatOrder(order: { customerName: string; partName: string }) {
  return `${order.customerName} / ${order.partName}`;
}

function formatUser(user: { displayName: string; username: string } | null) {
  return user ? user.displayName || user.username : "-";
}

const recordTypeLabels = {
  completed: "加工",
  shipped: "出货",
} as const;

const machineStatusOptions: Array<{ value: MachineStatus; label: string }> = [
  { value: "active", label: machineStatusLabels.active },
  { value: "idle", label: machineStatusLabels.idle },
  { value: "maintenance", label: machineStatusLabels.maintenance },
  { value: "disabled", label: machineStatusLabels.disabled },
];

type RecordSort = "recordedAt" | "order";
type RecordDirection = "asc" | "desc";

function parseRecordSort(value: string | string[] | undefined): RecordSort {
  return value === "order" ? "order" : "recordedAt";
}

function parseRecordDirection(
  value: string | string[] | undefined,
): RecordDirection {
  return value === "asc" ? "asc" : "desc";
}

function compareOrders(
  a: { customerName: string; partName: string },
  b: { customerName: string; partName: string },
) {
  return formatOrder(a).localeCompare(formatOrder(b), "zh-CN");
}

function sortProductionRecords<
  T extends { recordedAt: Date; order: { customerName: string; partName: string } },
>(records: T[], sort: RecordSort, direction: RecordDirection) {
  const sorted = [...records].sort((a, b) => {
    const comparison =
      sort === "order"
        ? compareOrders(a.order, b.order) ||
          b.recordedAt.getTime() - a.recordedAt.getTime()
        : a.recordedAt.getTime() - b.recordedAt.getTime() ||
          compareOrders(a.order, b.order);

    return direction === "asc" ? comparison : -comparison;
  });

  return sorted;
}

function buildRecordSortHref(
  machineId: string,
  sort: RecordSort,
  currentSort: RecordSort,
  currentDirection: RecordDirection,
) {
  const nextDirection =
    sort === currentSort && currentDirection === "asc" ? "desc" : "asc";
  return `/machines/${machineId}?recordSort=${sort}&recordDirection=${nextDirection}`;
}

function SortableRecordHeader({
  machineId,
  label,
  sort,
  currentSort,
  currentDirection,
}: {
  machineId: string;
  label: string;
  sort: RecordSort;
  currentSort: RecordSort;
  currentDirection: RecordDirection;
}) {
  const active = sort === currentSort;
  const nextDirection =
    active && currentDirection === "asc" ? "倒序" : "正序";
  const ariaLabel = active
    ? `${label}${currentDirection === "asc" ? "正序" : "倒序"}，点击切换为${nextDirection}`
    : `${label}排序，点击切换为正序`;

  return (
    <Link
      href={buildRecordSortHref(machineId, sort, currentSort, currentDirection)}
      aria-label={ariaLabel}
      className="inline-flex items-center gap-1 rounded-sm text-slate-600 transition hover:text-slate-950 focus:outline-none focus:ring-2 focus:ring-slate-300"
    >
      <span aria-hidden="true">{label}</span>
      <span
        aria-hidden="true"
        className="inline-flex flex-col text-[9px] leading-[8px]"
      >
        <span
          className={
            active && currentDirection === "asc"
              ? "text-slate-950"
              : "text-slate-300"
          }
        >
          ▲
        </span>
        <span
          className={
            active && currentDirection === "desc"
              ? "text-slate-950"
              : "text-slate-300"
          }
        >
          ▼
        </span>
      </span>
    </Link>
  );
}

export default async function MachineDetailPage({
  params,
  searchParams = Promise.resolve({}),
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{
    orderId?: string | string[];
    recordSort?: string | string[];
    recordDirection?: string | string[];
  }>;
}) {
  const { id } = await params;
  const sortParams = await searchParams;
  const user = await requireUser();
  const [machine, orders] = await Promise.all([
    getMachine(user.workspaceId, id),
    listOrders(user.workspaceId, {}),
  ]);
  const recordSort = parseRecordSort(sortParams.recordSort);
  const recordDirection = parseRecordDirection(sortParams.recordDirection);
  const productionRecords = sortProductionRecords(
    machine.productionRecords,
    recordSort,
    recordDirection,
  );
  const canManageMachines = user.role === "manager";
  const assignedOrderIds = new Set(
    machine.orderAssignments.map((assignment) => assignment.orderId),
  );
  const availableOrders = orders.filter(
    (order) =>
      order.status !== "completed" && !assignedOrderIds.has(order.id),
  );
  const recordableOrders = machine.orderAssignments.map(
    (assignment) => assignment.order,
  );
  const requestedOrderId =
    typeof sortParams.orderId === "string" ? sortParams.orderId : "";
  const selectedOrderId = recordableOrders.some(
    (order) => order.id === requestedOrderId,
  )
    ? requestedOrderId
    : recordableOrders.length === 1
      ? recordableOrders[0].id
      : "";
  const canRecord = recordableOrders.length > 0;
  const availableOrderOptions = availableOrders.map((order) => ({
    value: order.id,
    label: formatOrder(order),
  }));
  const recordOrderOptions = [
    ...(recordableOrders.length === 1
      ? []
      : [
          {
            value: "",
            label:
              recordableOrders.length === 0
                ? "暂无可录入订单"
                : "请选择订单",
          },
        ]),
    ...recordableOrders.map((order) => ({
      value: order.id,
      label: formatOrder(order),
    })),
  ];

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <Link
            href="/machines"
            className="text-sm font-medium text-slate-500 hover:text-slate-950"
          >
            返回机器列表
          </Link>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold text-slate-950">
              {machine.code}
            </h1>
            <StatusBadge status={machine.status} labels={machineStatusLabels} />
          </div>
        </div>
      </header>

      <section className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="grid gap-6">
          <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-base font-semibold text-slate-950">
                机器信息
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <CreateEntityDialog
                  buttonLabel="编辑机器"
                  title="编辑机器"
                  buttonIcon="pencil"
                  buttonVariant="secondary"
                >
                  <div className="grid gap-4">
                    <form action={updateMachineAction} className="grid gap-4">
                      <input type="hidden" name="machineId" value={machine.id} />
                      <SelectInput
                        label="机器状态"
                        id="editMachineStatus"
                        name="status"
                        defaultValue={machine.status}
                        options={machineStatusOptions}
                      />
                      <Textarea
                        label="机器备注"
                        id="editMachineNotes"
                        name="notes"
                        defaultValue={machine.notes ?? ""}
                      />
                      <SubmitButton>保存机器</SubmitButton>
                    </form>
                    {canManageMachines ? (
                      <form
                        action={deleteMachineAction}
                        className="border-t border-slate-200 pt-4"
                      >
                        <input type="hidden" name="machineId" value={machine.id} />
                        <DeleteMachineButton />
                      </form>
                    ) : null}
                  </div>
                </CreateEntityDialog>
              </div>
            </div>
            <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-slate-500">机器名称</dt>
                <dd className="mt-1 font-medium text-slate-950">
                  {machine.code}
                </dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-slate-500">备注</dt>
                <dd className="mt-1 whitespace-pre-wrap text-slate-950">
                  {machine.notes || "-"}
                </dd>
              </div>
            </dl>
          </section>

          <section className="rounded-lg border border-slate-200 bg-white shadow-sm">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 className="text-base font-semibold text-slate-950">
                生产记录
              </h2>
            </div>
            {productionRecords.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                当前机器还没有生产记录。
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-200 text-sm">
                  <thead className="bg-slate-50 text-left text-xs font-medium uppercase text-slate-500">
                    <tr>
                      <th className="px-4 py-3">
                        <SortableRecordHeader
                          machineId={machine.id}
                          label="记录时间"
                          sort="recordedAt"
                          currentSort={recordSort}
                          currentDirection={recordDirection}
                        />
                      </th>
                      <th className="px-4 py-3">
                        <SortableRecordHeader
                          machineId={machine.id}
                          label="订单"
                          sort="order"
                          currentSort={recordSort}
                          currentDirection={recordDirection}
                        />
                      </th>
                      <th className="whitespace-nowrap px-4 py-3">类型</th>
                      <th className="whitespace-nowrap px-4 py-3 text-right">
                        数量
                      </th>
                      <th className="whitespace-nowrap px-4 py-3">录入人</th>
                      <th className="whitespace-nowrap px-4 py-3">修改人</th>
                      <th className="px-4 py-3">备注</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {productionRecords.map((record) => (
                      <tr key={record.id}>
                        <td className="whitespace-nowrap px-4 py-4 text-slate-950">
                          {formatBusinessDateTime(record.recordedAt)}
                        </td>
                        <td className="px-4 py-4 text-slate-950">
                          <Link
                            href={`/orders/${record.order.id}`}
                            className="font-medium text-slate-950 underline-offset-4 hover:underline"
                          >
                            {formatOrder(record.order)}
                          </Link>
                        </td>
                        <td className="whitespace-nowrap px-4 py-4 text-slate-950">
                          {recordTypeLabels[record.type]}
                        </td>
                        <td className="whitespace-nowrap px-4 py-4 text-right font-medium text-slate-950">
                          {record.quantity}
                        </td>
                        <td className="whitespace-nowrap px-4 py-4 text-slate-950">
                          {formatUser(record.createdByUser)}
                        </td>
                        <td className="whitespace-nowrap px-4 py-4 text-slate-950">
                          {formatUser(record.updatedByUser)}
                        </td>
                        <td className="px-4 py-4 text-slate-600">
                          {record.notes || "-"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>

        <aside className="grid content-start gap-6 pb-24 md:pb-0">
          <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="text-base font-semibold text-slate-950">关联订单</h2>
            {machine.orderAssignments.length === 0 ? (
              <p className="mt-3 text-sm text-slate-500">
                这台机器还没有关联未完成订单。
              </p>
            ) : (
              <div className="mt-4 grid gap-3">
                {machine.orderAssignments.map((assignment) => {
                  const order = assignment.order;
                  const progress = summarizeProgressRecords(
                    order.productionRecords,
                  );

                  return (
                    <div
                      key={assignment.orderId}
                      className="grid gap-3 rounded-md border border-slate-200 p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-2 text-sm">
                          <Link
                            href={`/orders/${order.id}`}
                            className="font-medium text-slate-950 underline-offset-4 hover:underline"
                          >
                            {formatOrder(order)}
                          </Link>
                          <StatusBadge
                            status={order.status}
                            labels={orderStatusLabels}
                          />
                        </div>
                        <form action={unlinkMachineAction}>
                          <input
                            type="hidden"
                            name="machineId"
                            value={machine.id}
                          />
                          <input
                            type="hidden"
                            name="orderId"
                            value={order.id}
                          />
                          <UnlinkMachineOrderButton />
                        </form>
                      </div>
                      <OrderProgressBars
                        plannedQuantity={order.plannedQuantity}
                        completedQuantity={progress.completedQuantity}
                        shippedQuantity={progress.shippedQuantity}
                        className="w-full sm:w-48"
                      />
                    </div>
                  );
                })}
              </div>
            )}
            {availableOrders.length === 0 ? (
              <p className="mt-3 text-sm text-slate-500">
                当前没有其他可关联的未完成订单。
              </p>
            ) : (
              <form action={linkMachineAction} className="mt-4 grid gap-4">
                <input type="hidden" name="machineId" value={machine.id} />
                <SelectInput
                  label="可关联订单"
                  name="orderId"
                  defaultValue={availableOrders[0]?.id}
                  options={availableOrderOptions}
                  required
                />
                <SubmitButton>保存关联</SubmitButton>
              </form>
            )}
          </section>

          <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="text-base font-semibold text-slate-950">录入记录</h2>
            {!canRecord ? (
              <p className="mt-3 text-sm text-slate-500">
                这台机器没有关联未完成订单，不能录入生产记录。
              </p>
            ) : null}
            <form action={createMachineRecordAction} className="mt-4 grid gap-4">
              <input type="hidden" name="machineId" value={machine.id} />
              <SelectInput
                label="目标订单"
                name="orderId"
                defaultValue={selectedOrderId}
                options={recordOrderOptions}
                required
                disabled={!canRecord}
              />
              <TextInput
                label="记录时间"
                name="recordedAt"
                type="datetime-local"
                defaultValue={formatDateTimeLocalValue()}
                disabled={!canRecord}
              />
              <NumberInput
                label="加工数量"
                name="completedQuantity"
                min={0}
                step={1}
                defaultValue={0}
                disabled={!canRecord}
              />
              <NumberInput
                label="出货数量"
                name="shippedQuantity"
                min={0}
                step={1}
                defaultValue={0}
                disabled={!canRecord}
              />
              <Textarea
                label="备注"
                name="notes"
                disabled={!canRecord}
              />
              <SubmitButton disabled={!canRecord}>保存记录</SubmitButton>
            </form>
          </section>
        </aside>
      </section>
    </div>
  );
}
