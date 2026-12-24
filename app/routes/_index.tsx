import type { LoaderFunctionArgs } from "react-router";
import { redirect, Form, useLoaderData } from "react-router";
import { login } from "../shopify.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const url = new URL(request.url);
  if (url.searchParams.get("shop")) {
    throw redirect(`/app?${url.searchParams.toString()}`);
  }
  return { showForm: Boolean(login) };
};

export default function Index() {
  const { showForm } = useLoaderData<typeof loader>();

  return (
    <main
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "#f6f6f7",
        fontFamily: "Inter, -apple-system, BlinkMacSystemFont, sans-serif",
        padding: "24px",
      }}
    >
      <div
        style={{
          background: "#fff",
          borderRadius: "12px",
          padding: "36px",
          maxWidth: "460px",
          width: "100%",
          boxShadow: "0 2px 12px rgba(0,0,0,0.08)",
        }}
      >
        <h1 style={{ margin: "0 0 8px", fontSize: "24px", color: "#111827" }}>
          OtterWP Sale Scheduler
        </h1>
        <p style={{ margin: "0 0 24px", color: "#4b5563", lineHeight: 1.5 }}>
          Schedule multiple future sales, BOGO deals, tiered volume discounts,
          spend thresholds, free gifts, and AI-powered promotions natively for
          Shopify.
        </p>
        {showForm && (
          <Form method="post" action="/auth/login">
            <label
              htmlFor="shop"
              style={{
                display: "block",
                fontWeight: 600,
                fontSize: "14px",
                marginBottom: "6px",
                color: "#1f2937",
              }}
            >
              Shop domain
            </label>
            <input
              id="shop"
              type="text"
              name="shop"
              placeholder="my-store.myshopify.com"
              required
              style={{
                width: "100%",
                padding: "10px 12px",
                borderRadius: "8px",
                border: "1px solid #d1d5db",
                marginBottom: "14px",
                boxSizing: "border-box",
              }}
            />
            <button
              type="submit"
              style={{
                width: "100%",
                padding: "11px 16px",
                borderRadius: "8px",
                border: "none",
                background: "#008060",
                color: "#fff",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Open in Shopify Admin
            </button>
          </Form>
        )}
      </div>
    </main>
  );
}
