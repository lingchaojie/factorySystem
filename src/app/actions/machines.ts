"use server";

import { MachineStatus } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireManager } from "@/lib/auth";
import { requireWorkspaceId } from "@/lib/workspace";
import {
  createMachine,
  deleteMachine,
  linkMachineToOrder,
  unlinkMachineFromOrder,
  updateMachine,
} from "@/server/services/machines";

const machineStatuses = new Set<MachineStatus>([
  "active",
  "idle",
  "maintenance",
  "disabled",
]);

function getString(formData: FormData, name: string): string {
  return String(formData.get(name) ?? "");
}

function parseMachineStatus(value: FormDataEntryValue | null): MachineStatus {
  if (!value) return "active";
  const status = String(value);
  if (!machineStatuses.has(status as MachineStatus)) {
    throw new Error("机器状态无效");
  }
  return status as MachineStatus;
}

function revalidateMachineOrderAssignment(machineId: string, orderId: string) {
  revalidatePath("/machines");
  revalidatePath(`/machines/${machineId}`);
  revalidatePath("/orders");
  revalidatePath(`/orders/${orderId}`);
}

export async function createMachineAction(formData: FormData) {
  const user = await requireManager();
  const code = getString(formData, "code");

  await createMachine(user.workspaceId, {
    code,
    name: code.trim(),
    model: "",
    location: "",
    status: parseMachineStatus(formData.get("status")),
    notes: getString(formData, "notes"),
  });

  revalidatePath("/machines");
  redirect("/machines");
}

export async function deleteMachineAction(formData: FormData) {
  const user = await requireManager();
  const machineId = getString(formData, "machineId");

  if (!machineId) throw new Error("机器必填");

  await deleteMachine(user.workspaceId, machineId);

  revalidatePath("/machines");
  redirect("/machines");
}

export async function updateMachineAction(formData: FormData) {
  const workspaceId = await requireWorkspaceId();
  const machineId = getString(formData, "machineId");

  if (!machineId) throw new Error("机器必填");

  await updateMachine(workspaceId, machineId, {
    status: parseMachineStatus(formData.get("status")),
    notes: getString(formData, "notes"),
  });

  revalidatePath("/machines");
  revalidatePath(`/machines/${machineId}`);
  redirect(`/machines/${machineId}`);
}

export async function linkMachineAction(formData: FormData) {
  const workspaceId = await requireWorkspaceId();
  const machineId = getString(formData, "machineId");
  const orderId = getString(formData, "orderId");

  if (!machineId) throw new Error("机器必填");
  if (!orderId) throw new Error("订单必填");

  await linkMachineToOrder(workspaceId, machineId, orderId);

  revalidateMachineOrderAssignment(machineId, orderId);
  redirect(`/machines/${machineId}?orderId=${encodeURIComponent(orderId)}`);
}

export async function unlinkMachineAction(formData: FormData) {
  const workspaceId = await requireWorkspaceId();
  const machineId = getString(formData, "machineId");
  const orderId = getString(formData, "orderId");

  if (!machineId) throw new Error("机器必填");
  if (!orderId) throw new Error("订单必填");

  await unlinkMachineFromOrder(workspaceId, machineId, orderId);

  revalidateMachineOrderAssignment(machineId, orderId);
  redirect(`/machines/${machineId}`);
}
