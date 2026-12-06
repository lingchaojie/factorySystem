"use server";

import { ProductionRecordType } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { parseNonNegativeQuantity, parsePositiveQuantity } from "@/domain/factory";
import { parseBusinessDateTimeLocal } from "@/lib/business-time";
import { requireUser } from "@/lib/auth";
import { requireWorkspaceId } from "@/lib/workspace";
import {
  createProductionRecord,
  deleteProductionRecord,
  updateProductionRecord,
} from "@/server/services/records";

function getString(formData: FormData, name: string): string {
  return String(formData.get(name) ?? "");
}

function getRecordId(formData: FormData): string {
  const recordId = getString(formData, "recordId");
  if (!recordId) throw new Error("记录必填");
  return recordId;
}

function parseRecordedAt(value: FormDataEntryValue | null): Date {
  if (!value || !String(value).trim()) {
    throw new Error("记录时间必填");
  }

  const recordedAt = parseBusinessDateTimeLocal(String(value));
  if (Number.isNaN(recordedAt.getTime())) {
    throw new Error("记录时间无效");
  }
  return recordedAt;
}

function parseRecordType(value: FormDataEntryValue | null): ProductionRecordType {
  const type = String(value ?? "");
  if (type !== "completed" && type !== "shipped") {
    throw new Error("记录类型无效");
  }
  return type;
}

function revalidateRecordDependencies(result?: {
  machineId?: string | null;
  orderId?: string | null;
}) {
  revalidatePath("/records");
  revalidatePath("/orders");
  revalidatePath("/machines");

  if (result?.orderId) {
    revalidatePath(`/orders/${result.orderId}`);
  }
  if (result?.machineId) {
    revalidatePath(`/machines/${result.machineId}`);
  }
}

async function saveProductionRecord(
  user: Awaited<ReturnType<typeof requireUser>>,
  formData: FormData,
) {
  const machineId = getString(formData, "machineId");
  const orderId = getString(formData, "orderId");

  if (!machineId) throw new Error("机器必填");
  if (!orderId) throw new Error("订单必填");

  const recordedAtValue = getString(formData, "recordedAt");
  const recordedAt = recordedAtValue
    ? parseRecordedAt(recordedAtValue)
    : new Date();

  await createProductionRecord(user.workspaceId, {
    machineId,
    orderId,
    recordedAt,
    completedQuantity: parseNonNegativeQuantity(
      getString(formData, "completedQuantity") || "0",
      "加工数量",
    ),
    shippedQuantity: parseNonNegativeQuantity(
      getString(formData, "shippedQuantity") || "0",
      "出货数量",
    ),
    notes: getString(formData, "notes"),
    actorUserId: user.id,
  });

  return { machineId, orderId };
}

export async function createMachineRecordAction(formData: FormData) {
  const user = await requireUser();
  const { machineId, orderId } = await saveProductionRecord(user, formData);

  revalidateRecordDependencies({ machineId, orderId });
  redirect(`/machines/${machineId}?orderId=${encodeURIComponent(orderId)}`);
}

export async function createOrderRecordAction(formData: FormData) {
  const user = await requireUser();
  let target: Awaited<ReturnType<typeof saveProductionRecord>>;
  try {
    target = await saveProductionRecord(user, formData);
  } catch (error) {
    if (error instanceof Error && error.constructor === Error) {
      return { error: error.message };
    }
    throw error;
  }

  revalidateRecordDependencies(target);
  return { error: null };
}

export async function updateRecordAction(formData: FormData) {
  const user = await requireUser();
  const recordId = getRecordId(formData);

  const updated = await updateProductionRecord(user.workspaceId, recordId, {
    recordedAt: parseRecordedAt(formData.get("recordedAt")),
    type: parseRecordType(formData.get("type")),
    quantity: parsePositiveQuantity(getString(formData, "quantity"), "记录数量"),
    notes: getString(formData, "notes"),
    actorUserId: user.id,
  });

  revalidateRecordDependencies(updated);
}

export async function deleteRecordAction(formData: FormData) {
  const workspaceId = await requireWorkspaceId();
  const recordId = getRecordId(formData);

  const deleted = await deleteProductionRecord(workspaceId, recordId);

  revalidateRecordDependencies(deleted);
}
