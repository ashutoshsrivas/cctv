import { NextResponse } from "next/server";

const BACKEND_URL = process.env.INFERENCE_URL ?? "http://127.0.0.1:8000";

/**
 * Proxies a single frame to the Python inference server. Keeping this on the
 * server side means the browser never needs to reach the Python process
 * directly (no CORS, and the backend can stay bound to localhost).
 */
export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ detail: "Expected a JSON body" }, { status: 400 });
  }

  const image = (body as { image?: unknown })?.image;
  if (typeof image !== "string" || image.length === 0) {
    return NextResponse.json(
      { detail: "Missing `image` (base64 data URL)" },
      { status: 400 },
    );
  }

  try {
    const upstream = await fetch(`${BACKEND_URL}/predict`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image }),
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });

    const payload = await upstream.json().catch(() => ({
      detail: "Inference server returned a non-JSON response",
    }));
    return NextResponse.json(payload, { status: upstream.status });
  } catch (error) {
    const detail =
      error instanceof Error && error.name === "TimeoutError"
        ? "Inference server timed out"
        : `Cannot reach the inference server at ${BACKEND_URL}. Is it running?`;
    return NextResponse.json({ detail }, { status: 502 });
  }
}
