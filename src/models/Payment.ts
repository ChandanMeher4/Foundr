import { Schema, model, models } from "mongoose";
import {
  PAYMENT_STATUSES,
  type PaymentStatus,
} from "../lib/domain-constants";

export { PAYMENT_STATUSES, type PaymentStatus };

const PaymentSchema = new Schema(
  {
    reservationId: { type: String, required: true, unique: true, index: true },
    orderId: { type: String, required: true, unique: true, index: true },
    paymentId: { type: String, sparse: true, index: true },
    idempotencyKey: { type: String, index: true },
    projectId: {
      type: Schema.Types.ObjectId,
      ref: "Project",
      required: true,
      index: true,
    },
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    amountPaise: {
      type: Number,
      required: true,
      validate: {
        validator: (v: number) => Number.isInteger(v) && v >= 100,
        message: "amountPaise must be an integer >= 100",
      },
    },
    currency: { type: String, default: "INR" },
    status: {
      type: String,
      enum: PAYMENT_STATUSES,
      default: "created",
      index: true,
    },
    expiresAt: { type: Date },
    refundId: { type: String },
    lastError: { type: String },
  },
  { timestamps: true },
);

PaymentSchema.index({ userId: 1, projectId: 1, idempotencyKey: 1 });

export default models.Payment || model("Payment", PaymentSchema);
