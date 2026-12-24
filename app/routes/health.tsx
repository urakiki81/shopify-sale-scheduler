import prisma from "../db.server";

/**
 * Unauthenticated health-check endpoint for Railway, Fly.io, Render, and Google Cloud Run
 * zero-downtime rolling deploys & container auto-healing.
 */
export const loader = async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return Response.json(
      {
        ok: true,
        status: "healthy",
        db: "connected",
        timestamp: new Date().toISOString(),
      },
      {
        status: 200,
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch {
    return Response.json(
      {
        ok: false,
        status: "unhealthy",
        db: "disconnected",
        timestamp: new Date().toISOString(),
      },
      {
        status: 503,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }
};
