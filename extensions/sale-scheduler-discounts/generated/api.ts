export type Maybe<T> = T | null;
export type InputMaybe<T> = Maybe<T>;
export type Exact<T extends { [key: string]: unknown }> = { [K in keyof T]: T[K] };
export type MakeOptional<T, K extends keyof T> = Omit<T, K> & { [SubKey in K]?: Maybe<T[SubKey]> };
export type MakeMaybe<T, K extends keyof T> = Omit<T, K> & { [SubKey in K]: Maybe<T[SubKey]> };
export type MakeEmpty<T extends { [key: string]: unknown }, K extends keyof T> = { [_ in K]?: never };
export type Incremental<T> = T | { [P in keyof T]?: P extends ' $fragmentName' | '__typename' ? T[P] : never };
/** All built-in and custom scalars, mapped to their actual values */
export type Scalars = {
  ID: { input: string; output: string; }
  String: { input: string; output: string; }
  Boolean: { input: boolean; output: boolean; }
  Int: { input: number; output: number; }
  Float: { input: number; output: number; }
  Date: { input: string; output: string; }
  Decimal: { input: string; output: string; }
};

export type Cart = {
  __typename?: 'Cart';
  deliveryGroups: Array<CartDeliveryGroup>;
  lines: Array<CartLine>;
};

export type CartDeliveryGroup = {
  __typename?: 'CartDeliveryGroup';
  id: Scalars['ID']['output'];
};

export type CartLine = {
  __typename?: 'CartLine';
  cost: CartLineCost;
  id: Scalars['ID']['output'];
  merchandise: Merchandise;
  quantity: Scalars['Int']['output'];
};

export type CartLineCost = {
  __typename?: 'CartLineCost';
  amountPerQuantity: MoneyV2;
  subtotalAmount: MoneyV2;
  totalAmount: MoneyV2;
};

export type CustomProduct = {
  __typename?: 'CustomProduct';
  title: Scalars['String']['output'];
};

export type Discount = {
  __typename?: 'Discount';
  discountClasses: Array<DiscountClass>;
  metafield?: Maybe<Metafield>;
};


export type DiscountMetafieldArgs = {
  key: Scalars['String']['input'];
  namespace?: InputMaybe<Scalars['String']['input']>;
};

export enum DiscountClass {
  Order = 'ORDER',
  Product = 'PRODUCT',
  Shipping = 'SHIPPING'
}

export type Input = {
  __typename?: 'Input';
  cart: Cart;
  discount: Discount;
  shop: Shop;
};

export type LocalTime = {
  __typename?: 'LocalTime';
  date: Scalars['Date']['output'];
};

export type Merchandise = CustomProduct | ProductVariant;

export type Metafield = {
  __typename?: 'Metafield';
  value: Scalars['String']['output'];
};

export type MoneyV2 = {
  __typename?: 'MoneyV2';
  amount: Scalars['Decimal']['output'];
  currencyCode: Scalars['String']['output'];
};

export type Product = {
  __typename?: 'Product';
  id: Scalars['ID']['output'];
};

export type ProductVariant = {
  __typename?: 'ProductVariant';
  id: Scalars['ID']['output'];
  product: Product;
};

export type Shop = {
  __typename?: 'Shop';
  localTime: LocalTime;
};

export type CartDeliveryOptionsDiscountsGenerateRunInputQueryVariables = Exact<{ [key: string]: never; }>;


export type CartDeliveryOptionsDiscountsGenerateRunInputQuery = { __typename?: 'Input', cart: { __typename?: 'Cart', lines: Array<{ __typename?: 'CartLine', id: string, quantity: number, cost: { __typename?: 'CartLineCost', subtotalAmount: { __typename?: 'MoneyV2', amount: string } }, merchandise: { __typename: 'CustomProduct' } | { __typename: 'ProductVariant', id: string, product: { __typename?: 'Product', id: string } } }>, deliveryGroups: Array<{ __typename?: 'CartDeliveryGroup', id: string }> }, shop: { __typename?: 'Shop', localTime: { __typename?: 'LocalTime', date: string } }, discount: { __typename?: 'Discount', discountClasses: Array<DiscountClass>, metafield?: { __typename?: 'Metafield', value: string } | null } };

export type CartLinesDiscountsGenerateRunInputQueryVariables = Exact<{ [key: string]: never; }>;


export type CartLinesDiscountsGenerateRunInputQuery = { __typename?: 'Input', cart: { __typename?: 'Cart', lines: Array<{ __typename?: 'CartLine', id: string, quantity: number, cost: { __typename?: 'CartLineCost', subtotalAmount: { __typename?: 'MoneyV2', amount: string }, amountPerQuantity: { __typename?: 'MoneyV2', amount: string } }, merchandise: { __typename: 'CustomProduct' } | { __typename: 'ProductVariant', id: string, product: { __typename?: 'Product', id: string } } }> }, shop: { __typename?: 'Shop', localTime: { __typename?: 'LocalTime', date: string } }, discount: { __typename?: 'Discount', discountClasses: Array<DiscountClass>, metafield?: { __typename?: 'Metafield', value: string } | null } };
