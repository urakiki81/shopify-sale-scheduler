import {
  BlockStack,
  Box,
  Button,
  ButtonGroup,
  Checkbox,
  InlineStack,
  Text,
  TextField,
} from "@shopify/polaris";
import type { DiscountMethod } from "../lib/types";

interface DiscountMethodSectionProps {
  method: DiscountMethod;
  code: string;
  hasUsageLimit: boolean;
  usageLimit: string;
  appliesOncePerCustomer: boolean;
  onChangeMethod: (method: DiscountMethod) => void;
  onChangeCode: (code: string) => void;
  onChangeHasUsageLimit: (val: boolean) => void;
  onChangeUsageLimit: (val: string) => void;
  onChangeAppliesOncePerCustomer: (val: boolean) => void;
}

function generateRandomCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 8; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return `SAVE-${out.slice(0, 4)}${out.slice(4)}`;
}

export function DiscountMethodSection({
  method,
  code,
  hasUsageLimit,
  usageLimit,
  appliesOncePerCustomer,
  onChangeMethod,
  onChangeCode,
  onChangeHasUsageLimit,
  onChangeUsageLimit,
  onChangeAppliesOncePerCustomer,
}: DiscountMethodSectionProps) {
  return (
    <Box background="bg-surface-secondary" padding="300" borderRadius="200">
      <BlockStack gap="300">
        <InlineStack align="space-between" blockAlign="center" wrap>
          <Text as="h3" variant="headingSm">
            Method
          </Text>
          <ButtonGroup variant="segmented">
            <Button
              pressed={method === "automatic"}
              onClick={() => onChangeMethod("automatic")}
            >
              Automatic discount
            </Button>
            <Button
              pressed={method === "code"}
              onClick={() => {
                onChangeMethod("code");
                if (!code.trim()) {
                  onChangeCode(generateRandomCode());
                }
              }}
            >
              Discount code
            </Button>
          </ButtonGroup>
        </InlineStack>

        {method === "code" ? (
          <BlockStack gap="300">
            <InlineStack gap="200" blockAlign="end" wrap={false}>
              <div style={{ flex: 1 }}>
                <TextField
                  label="Discount code"
                  value={code}
                  onChange={(v) => onChangeCode(v.toUpperCase())}
                  placeholder="e.g., SUMMER20"
                  helpText="Customers must enter this code at checkout."
                  autoComplete="off"
                />
              </div>
              <Button onClick={() => onChangeCode(generateRandomCode())}>
                Generate random code
              </Button>
            </InlineStack>

            <BlockStack gap="150">
              <Text as="p" variant="bodySm" fontWeight="semibold">
                Maximum discount uses
              </Text>
              <Checkbox
                label="Limit number of times this discount can be used in total"
                checked={hasUsageLimit}
                onChange={onChangeHasUsageLimit}
              />
              {hasUsageLimit && (
                <div style={{ maxWidth: 160 }}>
                  <TextField
                    label="Total usage limit"
                    labelHidden
                    type="number"
                    min={1}
                    value={usageLimit}
                    onChange={setUsageLimitSafe(onChangeUsageLimit)}
                    autoComplete="off"
                  />
                </div>
              )}
              <Checkbox
                label="Limit to one use per customer"
                checked={appliesOncePerCustomer}
                onChange={onChangeAppliesOncePerCustomer}
              />
            </BlockStack>
          </BlockStack>
        ) : (
          <Text as="p" variant="bodySm" tone="subdued">
            Applies automatically in cart and checkout — no code required.
          </Text>
        )}
      </BlockStack>
    </Box>
  );
}

function setUsageLimitSafe(cb: (val: string) => void) {
  return (val: string) => cb(val);
}
