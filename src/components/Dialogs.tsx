"use client";

import { useCallback } from "react";
import { ExpenseDetail } from "./ExpenseDetail";
import { ExpenseForm } from "./ExpenseForm";
import { PaymentDetail } from "./PaymentDetail";
import { PaymentForm } from "./PaymentForm";
import { SettleUp, useSayRecorded } from "./SettleUp";
import { useGroup } from "./store";

export function Dialogs() {
  const { dialog, dialogId, changeDialog } = useGroup();
  // Saving can finish long after this was closed. Then whatever was opened since stays open.
  const close = useCallback(() => changeDialog(dialogId, null), [changeDialog, dialogId]);
  // Here, because the form is gone by the time there's something to say.
  const onRecorded = useSayRecorded();
  if (!dialog) return null;
  // The key makes each opening start afresh. Otherwise what's typed in one form could end up in, and change, what the next one is about.
  switch (dialog.kind) {
    case "expense":
      return <ExpenseForm key={dialogId} expense={dialog.expense} bill={dialog.bill} picks={dialog.picks} onClose={close} />;
    case "waiting":
      return <ExpenseForm key={dialogId} expense={null} waiting={dialog.waiting} onClose={close} />;
    case "schedule":
      return <ExpenseForm key={dialogId} expense={null} schedule={dialog.schedule} onClose={close} />;
    case "expense-detail":
      return <ExpenseDetail key={dialogId} expense={dialog.expense} onClose={close} />;
    case "settle":
      return <SettleUp key={dialogId} prefill={dialog.prefill} onClose={close} onRecorded={onRecorded} />;
    case "payment": {
      const { payment } = dialog;
      return <PaymentForm key={dialogId} payment={payment} prefill={{ from: payment.from_member, to: payment.to_member, amount: payment.amount_cents }} onClose={close} />;
    }
    case "payment-detail":
      return <PaymentDetail key={dialogId} payment={dialog.payment} onClose={close} />;
  }
}
