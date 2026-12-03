import { NextResponse } from "next/server";

const BACKEND_URL = process.env.INFERENCE_URL ?? "http://127.0.0.1:8000";

/** Reports whether the Python model server is up and which labels it loaded. */
export async function GET() {
  try {
    const upstream = await fetch(`${BACKEND_URL}/health`, {
      signal: AbortSignal.timeout(5_000),
      cache: "no-store",
    });
    const payload = await upstream.json();
    return NextResponse.json(payload, { status: upstream.status });
  } catch {
    return NextResponse.json(
      {
        ready: false,
        labels: [],
        error: `Cannot reach the inference server at ${BACKEND_URL}. Start it with: cd backend && .venv/bin/python main.py`,
      },
      { status: 502 },
    );
  }
}
