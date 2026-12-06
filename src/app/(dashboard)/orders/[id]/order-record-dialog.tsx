"use client";

import React, { type FormEvent, useRef, useState, useTransition } from "react";
import { createOrderRecordAction } from "@/app/actions/records";
import { CreateEntityDialog } from "@/components/create-entity-dialog";
import {
  NumberInput,
  SelectInput,
  SubmitButton,
  Textarea,
  TextInput,
} from "@/components/forms";

type OrderRecordDialogProps = {
  orderId: string;
  machineOptions: { value: string; label: string }[];
  defaultRecordedAt: string;
  unavailableReason?: string;
};

export function OrderRecordDialog({
  orderId,
  machineOptions,
  defaultRecordedAt,
  unavailableReason,
}: OrderRecordDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const defaultMachineId =
    machineOptions.length === 1 ? machineOptions[0].value : "";

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isPending) return;

    const form = event.currentTarget;
    const formData = new FormData(form);
    setError(null);
    setSaved(false);
    startTransition(async () => {
      const result = await createOrderRecordAction(formData);
      if (result.error) {
        setError(result.error);
        return;
      }

      form.reset();
      dialogRef.current?.close();
      setSaved(true);
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <CreateEntityDialog
        buttonLabel="录入记录"
        title="录入生产记录"
        dialogRef={dialogRef}
      >
        {unavailableReason ? (
          <p className="text-sm text-slate-600">{unavailableReason}</p>
        ) : (
          <form onSubmit={handleSubmit} aria-busy={isPending}>
            <input type="hidden" name="orderId" value={orderId} />
            <fieldset disabled={isPending} className="grid gap-4">
              <SelectInput
                label="录入机器"
                id="orderRecordMachine"
                name="machineId"
                defaultValue={defaultMachineId}
                options={
                  defaultMachineId
                    ? machineOptions
                    : [{ value: "", label: "请选择机器" }, ...machineOptions]
                }
                required
              />
              <TextInput
                label="记录时间"
                name="recordedAt"
                type="datetime-local"
                defaultValue={defaultRecordedAt}
              />
              <div className="grid grid-cols-2 gap-4">
                <NumberInput
                  label="加工数量"
                  name="completedQuantity"
                  min={0}
                  step={1}
                  defaultValue={0}
                />
                <NumberInput
                  label="出货数量"
                  name="shippedQuantity"
                  min={0}
                  step={1}
                  defaultValue={0}
                />
              </div>
              <Textarea label="记录备注" id="orderRecordNotes" name="notes" />
              {error ? (
                <p role="alert" className="text-sm text-red-700">
                  {error}
                </p>
              ) : null}
              <SubmitButton className="min-h-11">
                {isPending ? "保存中…" : "保存记录"}
              </SubmitButton>
            </fieldset>
          </form>
        )}
      </CreateEntityDialog>
      <span role="status" className="text-sm text-emerald-700 empty:sr-only">
        {saved ? "记录已保存" : ""}
      </span>
    </div>
  );
}
