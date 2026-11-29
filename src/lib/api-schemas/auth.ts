import { z } from "zod";
import { PUBLIC_SIGNUP_ROLES, USER_ROLES } from "../domain-constants";

const emailField = z
  .string()
  .trim()
  .toLowerCase()
  .email("Must be a valid email address")
  .max(254, "Email must be at most 254 characters");

const registerPasswordField = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .max(128, "Password must be at most 128 characters");

const loginPasswordField = z
  .string()
  .min(1, "Password is required")
  .max(128, "Password must be at most 128 characters");

export const RegisterBodySchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Name is required")
    .max(100, "Name must be at most 100 characters"),
  email: emailField,
  password: registerPasswordField,
  role: z.enum(PUBLIC_SIGNUP_ROLES).default("Investor"),
  city: z
    .string()
    .trim()
    .min(1, "City cannot be empty")
    .max(150, "City must be at most 150 characters")
    .optional()
    .default("Bengaluru"),
  companyName: z
    .string()
    .trim()
    .max(150, "Company name must be at most 150 characters")
    .optional()
    .default(""),
});

export const RegisterResponseSchema = z.object({
  message: z.string(),
  role: z.enum(USER_ROLES),
});

export const LoginBodySchema = z.object({
  email: emailField,
  password: loginPasswordField,
});

export const LoginResponseSchema = z.object({
  message: z.string(),
  user: z.object({
    id: z.unknown(),
    name: z.string(),
    role: z.enum(USER_ROLES),
    city: z.string(),
  }),
});

export const LogoutResponseSchema = z.object({
  message: z.string(),
});

export const OtpSendBodySchema = z.object({
  email: emailField,
});

export const OtpSendResponseSchema = z.object({
  message: z.string(),
});

export const OtpVerifyBodySchema = z.object({
  email: emailField,
  otp: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "OTP must be a 6-digit code"),
});

export const OtpVerifyResponseSchema = z.object({
  message: z.string(),
  role: z.enum(USER_ROLES),
});
