import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import {
  Link,
  Outlet,
  useLoaderData,
  useRouteError,
} from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider } from "@shopify/shopify-app-react-router/react";
import { AppProvider as PolarisAppProvider } from "@shopify/polaris";
import { NavMenu } from "@shopify/app-bridge-react";
import polarisTranslations from "@shopify/polaris/locales/en.json";
import polarisStyles from "@shopify/polaris/build/esm/styles.css?url";
import calendarStyles from "../styles/calendar.css?url";
import { getShopBillingStatus } from "../lib/billing.server";
import { authenticate } from "../shopify.server";
import { Banner, Box, Page } from "@shopify/polaris";

export const links = () => [
  { rel: "stylesheet", href: polarisStyles },
  { rel: "stylesheet", href: calendarStyles },
];

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session, admin } = await authenticate.admin(request);
  const billing = await getShopBillingStatus(session.shop, admin);
  return { apiKey: process.env.SHOPIFY_API_KEY || "", billing };
};

export default function AppLayout() {
  const { apiKey, billing } = useLoaderData<typeof loader>();

  return (
    <AppProvider embedded apiKey={apiKey}>
      <PolarisAppProvider i18n={polarisTranslations}>
        <NavMenu>
          <Link to="/app" rel="home">
            Calendar
          </Link>
          <Link to="/app/campaigns">Campaigns</Link>
          <Link to="/app/analytics">Analytics</Link>
          <Link to="/app/settings">Settings</Link>
        </NavMenu>

        {billing.enforced && !billing.hasActivePlan ? (
          <Page title="Choose a Plan to Activate OtterWP Sale Scheduler">
            <Box paddingBlockStart="400">
              <Banner
                tone="warning"
                title="Active Shopify subscription required"
                action={{
                  content: "Choose a Plan in Shopify",
                  url: billing.managePlansUrl,
                  target: "_top",
                }}
              >
                <p>
                  Select a Shopify Managed Pricing plan (including your free
                  trial) to schedule sales, sync native Shopify discounts, and
                  use Shopify Sidekick with OtterWP Sale Scheduler.
                </p>
              </Banner>
            </Box>
          </Page>
        ) : (
          <Outlet />
        )}
      </PolarisAppProvider>
    </AppProvider>
  );
}

export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
