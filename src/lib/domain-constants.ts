export const PROJECT_CATEGORIES = ["Residential", "Commercial", "Plot"] as const;
export type ProjectCategory = (typeof PROJECT_CATEGORIES)[number];

export const CONSTRUCTION_STAGES = [
  "Planning",
  "Foundation",
  "Structural",
  "Finishing",
] as const;
export type ConstructionStage = (typeof CONSTRUCTION_STAGES)[number];

export const PROJECT_STATUSES = [
  "Pending Review",
  "Live",
  "Funded",
  "Rejected",
  "Expired",
] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const USER_ROLES = ["Investor", "Developer", "Admin"] as const;
export type UserRoleConst = (typeof USER_ROLES)[number];

export const PUBLIC_SIGNUP_ROLES = ["Investor", "Developer"] as const;
export type PublicSignupRole = (typeof PUBLIC_SIGNUP_ROLES)[number];

export const MARKETPLACE_SORTS = ["newest", "trending"] as const;
export type MarketplaceSort = (typeof MARKETPLACE_SORTS)[number];

export const PAYMENT_STATUSES = [
  "created",
  "authorized",
  "captured",
  "failed",
  "expired",
  "refund_pending",
  "refunded",
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const DEAD_LETTER_STATUSES = [
  "open",
  "replaying",
  "replayed",
  "discarded",
] as const;
export type DeadLetterStatus = (typeof DEAD_LETTER_STATUSES)[number];
