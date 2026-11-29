import { NextResponse } from "next/server";
import dbConnect from "@/lib/db";
import User from "@/models/User";
import bcrypt from "bcryptjs";
import { signSessionToken, setSessionCookie } from "@/lib/auth";
import { getClientIp, rateLimit, rateLimitResponse } from "@/lib/rate-limit";
import { parseJsonBody } from "@/lib/validation";
import { RegisterBodySchema } from "@/lib/api-schemas";

export async function POST(req: Request) {
  try {
    const ip = getClientIp(req);
    const regLimit = await rateLimit({
      key: `register:ip:${ip}`,
      limit: 5,
      windowSeconds: 3600,
    });
    if (!regLimit.allowed) {
      return rateLimitResponse(5, regLimit);
    }

    const parsedBody = await parseJsonBody(req, RegisterBodySchema);
    if (!parsedBody.ok) return parsedBody.response;

    const { name, email, password, role, city, companyName } = parsedBody.data;

    await dbConnect();

    const existingUser = await User.findOne({ email });
    if (existingUser) {
      return NextResponse.json(
        { error: "An account with this email already exists." },
        { status: 400 },
      );
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    const newUser = await User.create({
      name,
      email,
      password: hashedPassword,
      role,
      city,
      companyName: role === "Developer" ? companyName : undefined,
    });

    const token = await signSessionToken({
      id: newUser._id.toString(),
      role,
      name: newUser.name,
      city: newUser.city,
    });

    await setSessionCookie(token);

    return NextResponse.json(
      { message: "Account created successfully!", role: newUser.role },
      { status: 201 },
    );
  } catch (error: unknown) {
    console.error("Signup Error:", error);
    return NextResponse.json(
      { error: "Failed to create account. Please try again." },
      { status: 500 },
    );
  }
}
