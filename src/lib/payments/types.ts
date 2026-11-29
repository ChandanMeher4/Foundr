import type mongoose from "mongoose";
import type { PaymentStatus } from "../../models/Payment";
import type { RazorpayPaymentEntity } from "../razorpay";

export interface ProjectReservationRecord {
  reservationId: string;
  userId: mongoose.Types.ObjectId | string;
  amount: number;
  idempotencyKey: string;
  razorpayOrderId?: string;
  status: "pending";
  expiresAt: Date;
  createdAt?: Date;
}

export interface LeanProjectWithReservations {
  _id: mongoose.Types.ObjectId;
  title: string;
  status: string;
  currentFunding: number;
  reservedFunding?: number;
  totalValuation: number;
  minInvestment: number;
  developerName?:
    | mongoose.Types.ObjectId
    | { _id?: mongoose.Types.ObjectId; name?: string; email?: string };
  reservations?: ProjectReservationRecord[];
  investors?: Array<{
    _id?: mongoose.Types.ObjectId;
    userId?: mongoose.Types.ObjectId | string;
    amount: number;
    idempotencyKey?: string;
  }>;
}

export interface LeanPaymentDoc {
  _id: mongoose.Types.ObjectId;
  reservationId: string;
  orderId: string;
  paymentId?: string;
  idempotencyKey?: string;
  projectId: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  amountPaise: number;
  currency: string;
  status: PaymentStatus;
  refundId?: string;
  lastError?: string;
  expiresAt?: Date;
}

export interface CaptureIntegrityCheckInput {
  payment: LeanPaymentDoc;
  fetchedPayment: RazorpayPaymentEntity | null;
  webhookOrderId?: string;
  webhookCurrency?: string;
  webhookAmountPaise?: number;
  expectedProjectId?: string;
  expectedUserId?: string;
  projectDoc: {
    _id: mongoose.Types.ObjectId;
    reservations?: ProjectReservationRecord[];
  } | null;
  userExists: boolean;
}

export interface RazorpayWebhookPayload {
  event?: string;
  payload?: {
    payment?: {
      entity?: {
        id?: string;
        order_id?: string;
        amount?: number;
        currency?: string;
        status?: string;
        error_description?: string;
        notes?: Record<string, string>;
      };
    };
    order?: {
      entity?: {
        id?: string;
        receipt?: string;
        amount?: number;
        currency?: string;
        status?: string;
        notes?: Record<string, string>;
      };
    };
    refund?: {
      entity?: {
        id?: string;
        payment_id?: string;
        amount?: number;
        status?: string;
      };
    };
  };
}

export function formatInr(value: number): string {
  return `₹${value.toLocaleString("en-IN")}`;
}
